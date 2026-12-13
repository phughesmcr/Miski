/** @returns a random string (base-36) */
function randomString(): string {
  return Math.random().toString(36).substring(2, 15);
}

/**
 * @public
 * The version of the library
 */
export const VERSION = "1.0.0-beta.5" as const;

/**
 * @internal
 * The minimum value for a Uint32
 */
export const MIN_UINT32 = 0 as const;

/**
 * @internal
 * The maximum value for a Uint32
 */
export const MAX_UINT32 = 0xffffffff as const;

/**
 * @internal
 * The minimum capacity for a World
 */
export const MIN_WORLD_CAPACITY = 8 as const;

/**
 * @internal
 * The key used to store the Entity's id
 */
export const ID_KEY = "id" as const;

/**
 * @internal
 * The symbol used to store the component's partition
 */
export const $_PARTITION_KEY: unique symbol = Symbol(`$_PARTITION_KEY_${randomString()}`);

/**
 * @internal
 * The symbol used to store the component definition id
 */
export const $_COMPONENT_ID_KEY: unique symbol = Symbol(`$_COMPONENT_ID_KEY_${randomString()}`);

/**
 * @internal
 * The symbol used to store the system's init function
 */
export const $_SYSTEM_INIT_KEY: unique symbol = Symbol(`$_SYSTEM_INIT_KEY_${randomString()}`);

/**
 * @internal
 * The symbol used to store the system's destroy function
 */
export const $_SYSTEM_DESTROY_KEY: unique symbol = Symbol(`$_SYSTEM_DESTROY_KEY_${randomString()}`);

/**
 * @internal
 * The symbol of a component instance's raw-restore tracker: engine code that writes columns directly (`SnapshotRing`)
 * calls it to mark owner slots changed and bump the instance's revision once.
 */
export const $_RAW_RESTORE_KEY: unique symbol = Symbol(`$_RAW_RESTORE_KEY_${randomString()}`);

/**
 * @internal
 * The symbol of a component instance's {@link RestoreHost}: what engine code that writes columns directly needs from
 * the owning world.
 */
export const $_RESTORE_HOST_KEY: unique symbol = Symbol(`$_RESTORE_HOST_KEY_${randomString()}`);

/**
 * @internal
 * The list of invalid names
 */
export const INVALID_NAMES: string[] = [
  "id",
  "$_PARTITION_KEY",
  "$_SYSTEM_INIT_KEY",
  "$_SYSTEM_DESTROY_KEY",
];

/**
 * @internal
 * The names PartitionedBuffer reserves, besides the `Object.prototype` member names (`constructor`, `toString`,
 * `__proto__`, ...). It does not export its own list, so this copy is for error messages only: PartitionedBuffer's
 * `isValidName` still decides what is rejected.
 */
export const PARTITION_RESERVED_NAMES: readonly string[] = [
  "isTag",
  "maxEntities",
  "name",
  "schema",
  "size",
  "deleteProperty",
  "get",
  "set",
  "prototype",
];

/**
 * @internal
 * The pattern a component, system or schema property name must match (PartitionedBuffer's naming rule).
 */
export const VALID_NAME_PATTERN: RegExp = /^(?![0-9])[a-zA-Z0-9$_]+$/;

/** @internal The longest valid name, in characters, after trimming. */
export const MAX_NAME_LENGTH: number = 255;

/**
 * @internal
 * The runtime's `Float16Array`, or `undefined` where it has none (older browsers, Electron and Node builds).
 * Only `f16` columns need it, so reference it through this constant: a bare `Float16Array` at module scope
 * throws a `ReferenceError` on import there and takes the whole library down with it.
 */
export const FLOAT16_ARRAY: Float16ArrayConstructor | undefined = typeof Float16Array === "function" ?
  Float16Array :
  undefined;

/** @internal Thrown by dirty-slot calls when the world was constructed without `dirtySlots: true`. */
export const DIRTY_SLOTS_DISABLED = "Dirty slots are not enabled. Pass dirtySlots: true to the world.";
