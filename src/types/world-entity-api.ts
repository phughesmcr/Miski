import type {
  BorrowedEntityIterator,
  BorrowedEntityList,
  Entity,
  QueryEntityList,
  SlotIndex,
} from "@/entity/entity.ts";
import type { Prefab } from "@/prefab/prefab.ts";
import type { Query } from "@/query/query.ts";
import type { ComponentBundle, ComponentBundleEntryInput } from "@/types/component-bundle.ts";

/** The public Entity management API */
export type WorldEntityAPI = {
  /** The capacity of the EntityManager */
  readonly capacity: number;
  /**
   * Create an entity, optionally with a component bundle attached atomically. The bundle is validated before
   * capacity is checked, and the entity goes straight into its final archetype.
   * @returns the new entity, or `undefined` if the world is at capacity. Handle `0` is valid, so compare with
   * `=== undefined`, not truthiness.
   * @throws {NotRegisteredError | ArgumentError | CapacityError | ComponentDataError} - If the bundle is invalid or
   * exceeds a component's owner cap
   */
  create<const TBundle extends readonly ComponentBundleEntryInput[] = readonly []>(
    bundle?: TBundle & ComponentBundle<TBundle>,
  ): Entity | undefined;
  /**
   * Create an entity, optionally with a component bundle attached atomically (see {@link WorldEntityAPI.create}).
   * @throws {CapacityError} - If the world's entity capacity is exhausted
   */
  createOrThrow<const TBundle extends readonly ComponentBundleEntryInput[] = readonly []>(
    bundle?: TBundle & ComponentBundle<TBundle>,
  ): Entity;
  /**
   * Occupy an exact free slot, including one `reservedSlots` keeps from {@link create}. Ignores the reuse veto and
   * does not move the next-fit cursor. An optional bundle is attached atomically, as in {@link create}.
   * @param slot - Raw slot index in `[0, capacity)`
   * @throws {ArgumentError} - If `slot` is out of range or already live
   * @throws {NotRegisteredError | ArgumentError | CapacityError | ComponentDataError} - If the bundle is invalid or
   * exceeds a component's owner cap
   */
  createAt<const TBundle extends readonly ComponentBundleEntryInput[] = readonly []>(
    slot: SlotIndex,
    bundle?: TBundle & ComponentBundle<TBundle>,
  ): Entity;
  /**
   * Skip free slots while `veto` returns `true`, or pass `null` to clear it. {@link create} and prefab instantiation
   * consult it; {@link createAt} does not. The predicate is not saved or rolled back: the caller owns any clock.
   * It runs inside allocation, for each free slot the search reaches, and may be asked about the same slot more than
   * once in a call (`instantiateMany` checks the slots fit before taking them, and {@link getAvailableCount} asks it
   * about every free slot), so keep it pure and allocation-free when spawns are on a hot path.
   * It must not change the world: creating, destroying, adding or removing components, instantiating a prefab,
   * rolling back or loading inside it throws a `WorldStateError`. Reads are fine.
   */
  setReuseVeto(veto: ((slot: number) => boolean) | null): void;
  /**
   * Call `listener` with the slot of every new entity, before any component is added to it: the place to initialize
   * per-slot data kept outside components. It covers every way of creating one, but not rollback or world load, which
   * restore entities. The listener must not create or destroy entities or change components; one that throws frees the
   * slot, and the create throws. Running listeners allocates nothing; adding or removing one does.
   * @returns A function that removes this registration
   */
  onCreate(listener: (slot: number) => void): () => void;
  /** Destroy an entity */
  destroy(entity: Entity): void;
  /**
   * Get active handles within raw slot bounds: inclusive start (default 0), exclusive end (default capacity).
   * Returns a pooled per-call iterator over a snapshot taken now, so nested loops are independent.
   */
  getActive(startSlot?: SlotIndex, endSlot?: SlotIndex): BorrowedEntityIterator;
  /**
   * One past the highest slot issued since the last rollback restore or world-save load. Destroying the top entity
   * does not lower it. A loaded save sets it from the highest live slot, so a trailing hole is dropped.
   */
  readonly highWater: number;
  /**
   * Live entities in ascending slot order, from 0 up to {@link highWater}.
   * Holes are skipped and there is no packing pass. The cursor reads the world on each step: destroying an entity it
   * has not reached drops that entity, and creating one at or above the cursor includes it. Creating one behind the
   * cursor does not rewind. Nested calls each get a cursor. Unlike {@link getActive}, this is not a snapshot.
   */
  inSlotOrder(): BorrowedEntityIterator;
  /** Get the number of active entities */
  getActiveCount(): number;
  /**
   * Get the number of slots `create` can still issue (reserved and vetoed slots excluded). O(1) without a veto; with
   * one it asks the veto about every free slot. `create` does not call this: it takes a slot or returns `undefined`.
   */
  getAvailableCount(): number;
  /** Check if an entity is active (its slot is live and its generation matches) */
  isActive(entity: Entity): boolean;
  /** Check if an entity is active and has no components */
  isEmpty(entity: Entity): boolean;
  /**
   * Query for entities. Returns a pooled per-call iterator over the query's current result, so nested loops over
   * the same query are independent and destroying or moving the current entity skips nothing.
   */
  query(query: Query): BorrowedEntityIterator;
  /** Query for entities as a dense reusable list for index-based hot loops */
  queryList(query: Query): BorrowedEntityList;
  /**
   * Entities that match the query now but did not when the refresh window began (since the last
   * `world.refresh()`), in first-touch order. Returns a pooled iterator that reads live world state on each step.
   */
  queryEntered(query: Query): IterableIterator<Entity>;
  /**
   * Entities that matched the query when the refresh window began but do not now, in first-touch order.
   * Reports the window-start handle, which may since have been destroyed. Returns a pooled live iterator.
   */
  queryExited(query: Query): IterableIterator<Entity>;
  /** Copy a borrowed entity list (such as a {@link queryList} or `instantiateMany` result) into a stable array */
  toArray(list: QueryEntityList): Entity[];
  /**
   * Create an entity from a prefab, or return `undefined` if the world is at capacity.
   * Every check finishes before allocation, so a rejected call creates nothing.
   * Override tuples merge field by field over the prefab defaults and may add components the prefab lacks.
   */
  instantiate<const TBundle extends readonly ComponentBundleEntryInput[] = readonly []>(
    prefab: Prefab,
    overrides?: TBundle & ComponentBundle<TBundle>,
  ): Entity | undefined;
  /**
   * Create an entity from a prefab
   * @throws {CapacityError} - If the world's entity capacity is exhausted
   */
  instantiateOrThrow<const TBundle extends readonly ComponentBundleEntryInput[] = readonly []>(
    prefab: Prefab,
    overrides?: TBundle & ComponentBundle<TBundle>,
  ): Entity;
  /**
   * Create `count` entities from a prefab, all or nothing, with the same overrides. Object override values are
   * shared by every new entity; prefab object defaults are cloned per entity.
   * Returns a borrowed list of the new entities in allocation order (valid until the next instantiate or world
   * mutation), or `undefined` if they do not all fit.
   */
  instantiateMany<const TBundle extends readonly ComponentBundleEntryInput[] = readonly []>(
    prefab: Prefab,
    count: number,
    overrides?: TBundle & ComponentBundle<TBundle>,
  ): BorrowedEntityList | undefined;
  /**
   * Create `count` entities from a prefab, all or nothing
   * @throws {CapacityError} - If fewer than `count` entity slots are free
   */
  instantiateManyOrThrow<const TBundle extends readonly ComponentBundleEntryInput[] = readonly []>(
    prefab: Prefab,
    count: number,
    overrides?: TBundle & ComponentBundle<TBundle>,
  ): BorrowedEntityList;
};
