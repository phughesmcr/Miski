import type { TypedArray } from "@/types/partitions.ts";

/**
 * Copies `column[owners[j]]` into `view[start + j]` for the first `count` owners.
 *
 * Each numeric type code gets its own function literal below, so V8 keeps separate type feedback per element type
 * and every loop stays monomorphic. One shared loop sees all element types and goes megamorphic (~40 ns per element
 * against 1-2 ns). The bodies are identical on purpose: do not fold them into a shared helper or a factory closure,
 * as closures from one literal share feedback.
 */
export type Gather = (
  view: TypedArray,
  start: number,
  column: TypedArray,
  owners: ArrayLike<number>,
  count: number,
) => void;

const gatherI8: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};
const gatherI16: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};
const gatherI32: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};
const gatherU8: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};
const gatherU16: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};
const gatherU32: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};
const gatherF32: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};
const gatherF64: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};
const gatherU8C: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};
const gatherF16: Gather = (view, start, column, owners, count) => {
  for (let j = 0; j < count; j++) view[start + j] = column[owners[j]!]!;
};

/** The gather for each numeric type code (indexed like `NUMERIC_FIELD_TYPES`); undefined for non-numeric codes. */
export const GATHERS: readonly (Gather | undefined)[] = Object.freeze([
  undefined,
  gatherI8,
  gatherI16,
  gatherI32,
  gatherU8,
  gatherU16,
  gatherU32,
  gatherF32,
  gatherF64,
  gatherU8C,
  undefined, // CODE_STRING
  undefined, // CODE_OBJECT
  gatherF16,
]);
