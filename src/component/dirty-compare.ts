import { ArgumentError } from "@/errors.ts";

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
 * Does not allocate and does not copy `current` into `shadow`. Copy the shadow after the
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
  let written = 0;
  const room = out.length;
  for (let slot = 0; slot < slotCount; slot++) {
    const base = slot * stride;
    for (let word = 0; word < stride; word++) {
      if (Object.is(current[base + word], shadow[base + word])) continue;
      if (written === room) {
        throw new ArgumentError(`collectDirtyCells out length ${room} cannot hold every dirty slot`);
      }
      out[written++] = slot;
      break;
    }
  }
  return written;
}
