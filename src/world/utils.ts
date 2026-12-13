import { isValidComponentArray } from "@/component/component.ts";
import { MIN_WORLD_CAPACITY } from "@/constants.ts";
import { MAX_WORLD_CAPACITY } from "@/entity/entity.ts";
import { WorldStateError } from "@/errors.ts";
import type { WorldSpec, WorldState } from "@/types/world-api.ts";
import { describeValue, hasOwnProperty, isObject, isPositiveUint32, isUint32 } from "@/utils.ts";

function hasUniqueComponentNames(components: WorldSpec["components"]): boolean {
  const names = new Set<string>();
  for (const component of components) {
    if (names.has(component.name)) return false;
    names.add(component.name);
  }
  return true;
}

/**
 * Why `reservedSlots` or `slotPolicy` is invalid, or `null` when those fields are absent or valid.
 * Other WorldSpec fields are checked by {@link isValidWorldSpec}.
 */
export function describeSlotOptionsError(spec: unknown): string | null {
  if (isObject(spec) === false) return null;
  if (hasOwnProperty(spec, "reservedSlots")) {
    const reserved = spec["reservedSlots"];
    if (!isUint32(reserved)) {
      return `reservedSlots must be an integer from 0 to capacity, got ${describeValue(reserved)}`;
    }
    const capacity = spec["capacity"];
    if (isUint32(capacity) && reserved > capacity) {
      return `reservedSlots must be from 0 to capacity (${capacity}), got ${reserved}`;
    }
  }
  if (hasOwnProperty(spec, "slotPolicy")) {
    const policy = spec["slotPolicy"];
    if (policy !== "next-fit" && policy !== "lowest-free") {
      return `slotPolicy must be "next-fit" or "lowest-free", got ${describeValue(policy)}`;
    }
  }
  return null;
}

/**
 * Test if an object is a valid WorldSpec
 * @param spec The object to test
 * @returns `true` if the object is a valid WorldSpec, `false` otherwise
 */
export function isValidWorldSpec(spec: unknown): spec is WorldSpec {
  if (isObject(spec) === false) return false;
  if (describeSlotOptionsError(spec) !== null) return false;
  const { capacity, components } = spec;
  return isPositiveUint32(capacity) && capacity >= MIN_WORLD_CAPACITY && capacity <= MAX_WORLD_CAPACITY &&
    isValidComponentArray(components) &&
    components.length > 0 && hasUniqueComponentNames(components) &&
    describeSharedStorageError(spec) === null &&
    describeDirtySlotsError(spec) === null;
}

/** Why `sharedStorage` is rejected, or `null` when it is absent or a boolean. */
export function describeSharedStorageError(spec: unknown): string | null {
  if (isObject(spec) === false || !Object.prototype.hasOwnProperty.call(spec, "sharedStorage")) return null;
  if (typeof spec["sharedStorage"] !== "boolean") return "sharedStorage must be a boolean";
  return null;
}

/** Why `dirtySlots` is rejected, or `null` when it is absent or a boolean. */
export function describeDirtySlotsError(spec: unknown): string | null {
  if (isObject(spec) === false || !Object.prototype.hasOwnProperty.call(spec, "dirtySlots")) return null;
  if (typeof spec["dirtySlots"] !== "boolean") return "dirtySlots must be a boolean";
  return null;
}

/**
 * Assert that the World is in the correct state
 * @param target - The target state
 * @param current - The current state
 * @throws {WorldStateError} - If the World is not in the correct state
 */
export function assertWorldState(target: WorldState, current: WorldState): void {
  if (current === target) return;
  switch (current) {
    case "uninitialized":
      throw new WorldStateError("World has not been initialized");
    case "initialized":
      throw new WorldStateError("World has already been initialized");
    case "destroyed":
      throw new WorldStateError("World has already been destroyed");
    case "error":
      throw new WorldStateError("World has encountered an error");
  }
}
