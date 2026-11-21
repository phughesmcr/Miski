import { isValidName as isValidNamePartitionedBuffer } from "@phughesmcr/partitionedbuffer";

import {
  INVALID_NAMES,
  MAX_NAME_LENGTH,
  MAX_UINT32,
  MIN_UINT32,
  PARTITION_RESERVED_NAMES,
  VALID_NAME_PATTERN,
} from "./constants.ts";
import type { TypedArray } from "./types/partitions.ts";

/** @return `true` if the object has the given key */
export function hasOwnProperty<T>(object: T, key: PropertyKey): key is keyof T {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/** @returns `true` if ```typeof n === 'number'``` */
function isNumber(n: unknown): n is number {
  return typeof n === "number";
}

/** @returns `true` if n is an integer, >= 0, <= 2^32 - 1 (4294967295)*/
export function isUint32(n: unknown): n is number {
  return isNumber(n) && Number.isInteger(n) && n >= MIN_UINT32 && n <= MAX_UINT32;
}

/** @returns true if `n` is an integer Uint32 > 0 */
export function isPositiveUint32(n: unknown): n is number {
  return isUint32(n) && n > 0;
}

/** Test if an object is a valid Record  */
export function isObject<T extends Record<string, unknown>>(object: unknown): object is T {
  return (typeof object === "object" && object !== null && !Array.isArray(object));
}

/**
 * A no-operation function
 * @returns {void}
 */
export function noop(..._args: unknown[]): void {}

/**
 * Test if a name is valid
 * @param name The name to test
 * @returns `true` if the name is valid
 */
export function isValidName(name: string): boolean {
  const initial = isValidNamePartitionedBuffer(name);
  return initial && !INVALID_NAMES.includes(name);
}

/** The longest string {@link describeValue} echoes before truncating it */
const MAX_DESCRIBED_STRING = 64;

/**
 * Format a value for an error message. Never throws (symbols, null-prototype objects) and truncates long strings.
 * @param value - Any value
 * @returns e.g. `"1abc"`, `0`, `undefined`, `an object`
 */
export function describeValue(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value.length > MAX_DESCRIBED_STRING ? `${value.slice(0, MAX_DESCRIBED_STRING)}...` : value);
  }
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "object") return "an object";
  if (typeof value === "function") return "a function";
  if (typeof value === "bigint") return `${value}n`;
  return String(value);
}

/**
 * Explain why a name fails validation, naming the rule it broke.
 *
 * PartitionedBuffer's `isValidName` (plus `extraReserved`) decides whether the name is valid, exactly as
 * {@link isValidName} does; this only classifies a rejected name.
 * @param label - What the name names, e.g. `component name` or `schema property`
 * @param name - The name to test (any value)
 * @param extraReserved - Names reserved in this context on top of PartitionedBuffer's set (default: Miski's)
 * @returns e.g. `schema property "size" is a reserved name (...)`, or `null` if the name is valid
 */
export function describeInvalidName(
  label: string,
  name: unknown,
  extraReserved: readonly string[] = INVALID_NAMES,
): string | null {
  if (typeof name !== "string") return `${label} must be a string, got ${describeValue(name)}`;
  if (isValidNamePartitionedBuffer(name) && !extraReserved.includes(name)) return null;
  const subject = `${label} ${describeValue(name)}`;
  const trimmed = name.trim();
  if (trimmed.length === 0) return `${subject} must not be empty`;
  if (trimmed.length > MAX_NAME_LENGTH) {
    return `${subject} must be at most ${MAX_NAME_LENGTH} characters, got ${trimmed.length}`;
  }
  if (!VALID_NAME_PATTERN.test(trimmed)) return `${subject} must match ${VALID_NAME_PATTERN}`;
  // Passes the length and pattern rules, so PartitionedBuffer or `extraReserved` reserves it.
  const reserved = [...PARTITION_RESERVED_NAMES, ...extraReserved].join(", ");
  return `${subject} is a reserved name (reserved: ${reserved}, and Object.prototype member names such as ` +
    "constructor and toString)";
}

/** @returns `true` if `value` is a thenable */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return !!value && typeof (value as PromiseLike<unknown>).then === "function";
}

/** Copy `array` into a new typed array of the same type and `length` (at least `array.length`). */
export function growTypedArray<T extends TypedArray>(array: T, length: number): T {
  const next = new (array.constructor as new (length: number) => T)(length);
  (next as unknown as { set(source: ArrayLike<number>): void }).set(array as ArrayLike<number>);
  return next;
}
