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

/** The element arrays {@link dirtyColumnsDiffer} reads, one entry per column. Reused between calls. */
export type ColumnCompare = {
  readonly cells: ArrayLike<number>[];
  readonly copies: ArrayLike<number>[];
  /** Elements per slot: 2 for a `Float64Array` compared by its bits, else 1. */
  readonly widths: number[];
};

const NO_CELLS: ArrayLike<number> = Object.freeze([]);

/**
 * Point `compare` at each column and its shadow. A float column whose shadow is the same typed array type is compared
 * through integer views, so two NaN payloads differ.
 */
export function prepareColumnCompare(
  compare: ColumnCompare,
  columns: readonly ArrayLike<number>[],
  shadow: readonly ArrayLike<number>[],
): void {
  for (let c = 0; c < columns.length; c++) {
    const column = columns[c]!;
    const copy = shadow[c]!;
    let width = floatWidth(column);
    if (width !== 0 && Object.getPrototypeOf(column) === Object.getPrototypeOf(copy)) {
      compare.cells[c] = bitsOf(column as Float32Array);
      compare.copies[c] = bitsOf(copy as Float32Array);
    } else {
      width = 1;
      compare.cells[c] = column;
      compare.copies[c] = copy;
    }
    compare.widths[c] = width;
  }
}

/** Drop the references `prepareColumnCompare` took, so a caller's shadow is not retained. */
export function releaseColumnCompare(compare: ColumnCompare): void {
  for (let c = 0; c < compare.cells.length; c++) compare.cells[c] = compare.copies[c] = NO_CELLS;
}

/** `true` when any of the first `count` prepared columns differs from its shadow at `slot`. */
export function dirtyColumnsDiffer(compare: ColumnCompare, count: number, slot: number): boolean {
  const { cells, copies, widths } = compare;
  for (let c = 0; c < count; c++) {
    const width = widths[c]!;
    const base = slot * width;
    if (!Object.is(cells[c]![base], copies[c]![base])) return true;
    if (width === 2 && !Object.is(cells[c]![base + 1], copies[c]![base + 1])) return true;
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
