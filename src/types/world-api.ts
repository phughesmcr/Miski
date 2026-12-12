import type { SlotAllocationPolicy } from "@/entity/slot-allocator.ts";
import type { DynamicComponent } from "@/types/component.ts";
import type { World } from "@/world/world.ts";
import type { WorldComponentAPI } from "@/types/world-component-api.ts";
import type { WorldEntityAPI } from "@/types/world-entity-api.ts";
import type { WorldSystemAPI } from "@/types/world-system-api.ts";

export type { SlotAllocationPolicy };

export type { ComponentBundle, ComponentBundleEntryFor, ComponentBundleEntryInput } from "@/types/component-bundle.ts";
export type {
  ComponentInstanceGetter,
  QueryManagerDependencies,
  WorldComponentAPI,
} from "@/types/world-component-api.ts";
export type { WorldEntityAPI } from "@/types/world-entity-api.ts";
export type { WorldSystemAPI } from "@/types/world-system-api.ts";

/** The specification for a World */
export type WorldSpec = {
  /** The maximum capacity of any World */
  capacity: number;
  /** The components to register in the World */
  components: DynamicComponent[];
  /**
   * Slots in `[0, reservedSlots)` are never issued by `create`. Claim them with `createAt`.
   * Default 0. Must be an integer from 0 to `capacity`.
   */
  reservedSlots?: number;
  /**
   * How `create` picks a free slot. Default `next-fit`.
   * `lowest-free` reuses the smallest eligible slot, which wraps that slot's generation under churn.
   */
  slotPolicy?: SlotAllocationPolicy;
  /**
   * When `true`, numeric columns are views of one SharedArrayBuffer (the `world.sharedMemory` getter).
   * `PartitionedBuffer` itself extends `ArrayBuffer`, so it cannot be shared; this opts into
   * `SharedPartitionedBuffer`. Requires `SharedArrayBuffer` (a cross-origin isolated page in browsers).
   * Only column values are shared: slot occupancy, generations and a capped (sparse) component's slot-to-row map
   * stay on the creating thread, so a worker cannot tell which slots are live. Column writes are not atomic.
   * Default `false`.
   */
  sharedStorage?: boolean;
  /**
   * When `true`, writes through the storage API set a sticky per-slot dirty bit (`isDirty` / `getDirty` /
   * `clearDirty`). A direct `storage.partitions` store does not: intercepting it needs a Proxy, which allocates
   * about half a byte per write and misses the hot-path budget. Default `false`, so worlds that never read the
   * bits allocate none.
   */
  dirtySlots?: boolean;
};

/** The state of a World */
export type WorldState = "uninitialized" | "initialized" | "destroyed" | "error";

/**
 * Public world surface available to systems and external callers: the `World` members passed to system `init` and
 * `destroy` hooks. Derived from `World`, so it always matches it.
 */
export type WorldContext = Pick<
  World,
  | "state"
  | "components"
  | "entities"
  | "systems"
  | "relations"
  | "init"
  | "destroy"
  | "onReady"
  | "refresh"
  | "frame"
  | "queryRevision"
>;

/** The result of a World API constructor */
export type WorldAPIResult = {
  /** The Component API */
  components: WorldComponentAPI;
  /** The Entity API */
  entities: WorldEntityAPI;
  /** The System API */
  systems: WorldSystemAPI;
};
