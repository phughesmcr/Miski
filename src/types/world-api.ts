import type { DynamicComponent } from "@/types/component.ts";
import type { World } from "@/world/world.ts";
import type { WorldComponentAPI } from "@/types/world-component-api.ts";
import type { WorldEntityAPI } from "@/types/world-entity-api.ts";
import type { WorldSystemAPI } from "@/types/world-system-api.ts";

export type { ComponentBundle, ComponentBundleEntryFor, ComponentBundleEntryInput } from "@/types/component-bundle.ts";
export type {
  ComponentInstanceGetter,
  QueryManagerDependencies,
  WorldComponentAPI,
} from "@/types/world-component-api.ts";
export type { WorldEntityAPI } from "@/types/world-entity-api.ts";
export type { WorldSystemAPI } from "@/types/world-system-api.ts";

/**
 * How `entities.create` picks a free slot.
 *
 * `next-fit` spreads reuse so handle generations wrap slowly. `lowest-free` always takes the smallest slot that
 * is not reserved and not vetoed.
 */
export type SlotAllocationPolicy = "next-fit" | "lowest-free";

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
