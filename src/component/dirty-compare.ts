import { FLOAT16_ARRAY } from "@/constants.ts";
import { ArgumentError } from "@/errors.ts";

/** Integer views over float arrays, built on first use so repeat calls allocate nothing. */
const BIT_VIEWS = new WeakMap<object, ArrayLike<number>>();

/** Integer elements per cell of a float typed array, or 0 for anything else. */
function floatWidth(cells: ArrayLike<number>): number {
  if (cells instanceof Float32Array) return 1;
  if (cells instanceof Float64Array) return 2;
  return FLOAT16_ARRAY !== undefined && cells instanceof FLOAT16_ARRAY ? 1 : 0;
}

/** The same memory as integers: a float read makes every NaN pattern look alike. */
function bitsOf(cells: Float32Array | Float64Array): ArrayLike<number> {
  let bits = BIT_VIEWS.get(cells);
  if (bits === undefined) {
    const { buffer, byteOffset, byteLength, BYTES_PER_ELEMENT } = cells;
    bits = BYTES_PER_ELEMENT === 2 ?
      new Uint16Array(buffer, byteOffset, byteLength / 2) :
      new Int32Array(buffer, byteOffset, byteLength / 4);
    BIT_VIEWS.set(cells, bits);
  }
  return bits;
}

/**
 * `true` when any column's cell at `slot` differs from the matching shadow cell.
 * Comparison is `Object.is`, so NaN matches NaN and `-0` does not match `0`.
 */
export function dirtyColumnsDiffer(
  columns: readonly ArrayLike<number>[],
  shadow: readonly ArrayLike<number>[],
  slot: number,
): boolean {
  for (let c = 0; c < columns.length; c++) {
    if (!Object.is(columns[c]![slot], shadow[c]![slot])) return true;
  }
  return false;
}

/**
 * Write each slot in `[0, slotCount)` whose row differs between `current` and `shadow`.
 *
 * Both views are row-major and the same shape: cell `slot * stride + word`. A flat word
 * block (one buffer, `slot * words + offset`) calls this with `stride = words`. A component's
 * columns are separate arrays; {@link dirtyColumnsDiffer} covers that shape, and
 * `world.components.collectDirty` walks live owners through it.
 *
 * Cells are compared with `Object.is`. When both views are float typed arrays of the same type, their bits are
 * compared, so integers stored in the same memory (every one of which may read as NaN) are told apart.
 *
 * Does not allocate after the first call with a given float view, and does not copy `current` into `shadow`. Copy the shadow after the
 * values have been sent. `out` must already have room for every differing slot.
 * @param current - Live cells
 * @param shadow - Previous cells, same length as `current`
 * @param stride - Cells per slot. A positive integer
 * @param slotCount - How many slots to compare, from slot 0
 * @param out - Receives differing slots in ascending order
 * @returns How many slots were written
 * @throws {ArgumentError} If `stride` or `slotCount` is not a valid count, the views are shorter
 * than `slotCount * stride`, or `out` cannot hold every differing slot
 */
export function collectDirtyCells(
  current: ArrayLike<number>,
  shadow: ArrayLike<number>,
  stride: number,
  slotCount: number,
  out: { readonly length: number; [index: number]: number },
): number {
  if (!Number.isInteger(stride) || stride < 1) {
    throw new ArgumentError(`collectDirtyCells stride must be a positive integer, got ${String(stride)}`);
  }
  if (!Number.isInteger(slotCount) || slotCount < 0) {
    throw new ArgumentError(`collectDirtyCells slotCount must be an integer >= 0, got ${String(slotCount)}`);
  }
  const cells = slotCount * stride;
  if (current.length < cells || shadow.length < cells) {
    throw new ArgumentError(
      `collectDirtyCells needs ${cells} cells, current length ${current.length}, shadow length ${shadow.length}`,
    );
  }
  const width = floatWidth(current);
  let a = current;
  let b = shadow;
  if (width !== 0 && Object.getPrototypeOf(current) === Object.getPrototypeOf(shadow)) {
    a = bitsOf(current as Float32Array);
    b = bitsOf(shadow as Float32Array);
    stride *= width;
  }
  let written = 0;
  const room = out.length;
  for (let slot = 0; slot < slotCount; slot++) {
    const base = slot * stride;
    for (let word = 0; word < stride; word++) {
      if (Object.is(a[base + word], b[base + word])) continue;
      if (written === room) {
        throw new ArgumentError(`collectDirtyCells out length ${room} cannot hold every dirty slot`);
      }
      out[written++] = slot;
      break;
    }
  }
  return written;
}
