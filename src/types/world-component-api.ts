import type { Component } from "@/component/component.ts";
import type { ComponentInstance } from "@/component/component-instance.ts";
import type { BorrowedEntityIterator, Entity, QueryEntityList } from "@/entity/entity.ts";
import type { Query } from "@/query/query.ts";
import type { ComponentBundle, ComponentBundleEntryInput } from "@/types/component-bundle.ts";
import type { DynamicComponent, DynamicComponentInstance } from "@/types/component.ts";
import type { ComponentData, ComponentValue, SchemaOrNull } from "@/types/partitions.ts";

/**
 * The public Component management API.
 *
 * Component values are read and written at one of three tiers:
 * - (a) hot path: `instance.storage.partitions[key][slot]` (raw, unguarded, no change tracking);
 * - (b) guarded cursor: `instance.proxy` (or `instance.get` / `instance.set` for one field);
 * - (c) world-level guarded calls: {@link getData} / {@link getDataOrThrow},
 *   {@link readDataInto} and {@link setData}.
 *
 * Plain names return `undefined` (or `false`) on an expected failure; `OrThrow` names throw.
 */
export type WorldComponentAPI = {
  /** The number of components registered */
  readonly count: number;
  /** A Record of ComponentInstances by Component name */
  readonly registry: Readonly<Record<string, DynamicComponentInstance>>;
  /**
   * Add a component to an entity, or update its data if already owned (upsert)
   * @param component - The component to add
   * @param entity - The entity to add the component to
   * @param data - The data to set for the component; omitted keys keep their current values
   * @remarks If the entity already owns the component, ownership is unchanged and any provided data is merged.
   * @throws {NotRegisteredError} - If the component is not registered
   * @throws {EntityNotFoundError} - If the entity is inactive
   */
  add(component: Component<null, null> | string, entity: Entity): void;
  add<TValue extends Exclude<SchemaOrNull, null>, TStorage extends Exclude<SchemaOrNull, null> = TValue>(
    component: Component<TValue, TStorage>,
    entity: Entity,
    data?: Partial<ComponentValue<TValue>>,
  ): void;
  /**
   * Add a component to every entity in a dense query list, updating data for entities that already own it (upsert)
   * @param component - The component to add
   * @param entities - The dense entity list to mutate
   * @param data - The data to set for the component; omitted keys keep their current values
   * @returns The number of entities whose ownership changed
   * @remarks Preflights the full list before mutating; inactive entities, duplicate entity IDs, and capacity failures
   * leave ownership, data, archetypes, changed state, and query caches unchanged.
   * @throws {NotRegisteredError} - If the component is not registered
   * @throws {EntityNotFoundError} - If any entity is inactive
   */
  addMany(component: Component<null, null> | string, entities: QueryEntityList): number;
  addMany<TValue extends Exclude<SchemaOrNull, null>, TStorage extends Exclude<SchemaOrNull, null> = TValue>(
    component: Component<TValue, TStorage>,
    entities: QueryEntityList,
    data?: Partial<ComponentValue<TValue>>,
  ): number;
  /**
   * Add or update a component bundle on one active entity.
   * @param entity - The entity to mutate
   * @param bundle - Unique component tuples, with optional data for data components
   * @throws {NotRegisteredError} - If any component is not registered
   * @throws {EntityNotFoundError} - If the entity is inactive
   */
  addBundle<const TBundle extends readonly ComponentBundleEntryInput[]>(
    entity: Entity,
    bundle: TBundle & ComponentBundle<TBundle>,
  ): void;
  /**
   * Check if an entity has a component
   * @param component - The component to check for
   * @param entity - The entity to check
   * @returns `true` if the entity has the component, `false` otherwise (including for an inactive entity)
   * @throws {NotRegisteredError} If the component is not registered
   */
  has<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
    entity: Entity,
  ): boolean;
  /**
   * Iterate the entities with one or more changed properties for a component in this refresh window
   * @param component - The component to get changed entities for
   * @returns A borrowed iterator of entities, valid until the next mutation or refresh
   * @throws {NotRegisteredError} - If the component is not registered
   */
  getChanged<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
  ): BorrowedEntityIterator;
  /**
   * `true` when an owning entity was written through the storage API since the last {@link clearDirty}.
   * A direct `storage.partitions` store does not set the bit. `refresh` does not clear it.
   * @throws {WorldStateError} If the world has not been initialized, or was constructed without `dirtySlots: true`
   * @throws {NotRegisteredError} If the component is not registered
   */
  isDirty<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
    entity: Entity,
  ): boolean;
  /**
   * Clear one entity's dirty bit, or every dirty bit of the component when `entity` is omitted.
   * @throws {WorldStateError} If the world has not been initialized, or was constructed without `dirtySlots: true`
   * @throws {NotRegisteredError} If the component is not registered
   */
  clearDirty<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
    entity?: Entity,
  ): void;
  /**
   * Entities with a dirty bit set, in ascending slot order. Not cleared by `refresh`.
   * A borrowed iterator, like {@link getChanged}.
   * @throws {WorldStateError} If the world has not been initialized, or was constructed without `dirtySlots: true`
   * @throws {NotRegisteredError} If the component is not registered
   */
  getDirty<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
  ): BorrowedEntityIterator;
  /**
   * Write owning entities whose dense numeric cells differ from `shadow` into `out`, in ascending slot order.
   *
   * `shadow` is one array per numeric column, in column order, each the same length as that column. String and
   * object columns are not compared. A flat row-major word block uses `collectDirtyCells` instead
   * (`slot * stride + word`). Does not allocate, does not read the sticky dirty bits, and does not require
   * `dirtySlots`. Copy `shadow` from the columns after sending; this call leaves it unchanged.
   * @returns How many handles were written at the front of `out`
   * @throws {WorldStateError} If the world has not been initialized
   * @throws {NotRegisteredError} If the component is not registered
   * @throws {ArgumentError} If the component is capped, `shadow` does not match the columns, or `out` is too short
   */
  collectDirty<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
    shadow: readonly ArrayLike<number>[],
    out: { readonly length: number; [index: number]: number },
  ): number;
  /**
   * Read a copy of an entity's component data (world-level guarded tier). Allocates one object per call; prefer
   * {@link readDataInto} in loops.
   * @param component - The component to read
   * @param entity - The entity to read
   * @returns The decoded data, or `undefined` if the entity is inactive, does not own the component, or the component
   * is a tag component with no data storage
   * @throws {NotRegisteredError} - If the component is not registered
   */
  getData(component: string, entity: Entity): ComponentData<SchemaOrNull> | undefined;
  getData<
    TValue extends SchemaOrNull,
    TStorage extends SchemaOrNull = TValue,
  >(
    component: Component<TValue, TStorage>,
    entity: Entity,
  ): ComponentData<TValue> | undefined;
  /**
   * Read a copy of an entity's component data, throwing when it is absent (world-level guarded tier).
   * @param component - The component to read
   * @param entity - The entity to read
   * @returns The decoded data
   * @throws {EntityNotFoundError} - If the entity is inactive
   * @throws {NotRegisteredError} - If the component is not registered
   * @throws {ComponentDataError} - If the component has no data storage
   * @throws {ComponentOwnershipError} - If the active entity does not own the component
   */
  getDataOrThrow(component: string, entity: Entity): ComponentData<SchemaOrNull>;
  getDataOrThrow<
    TValue extends SchemaOrNull,
    TStorage extends SchemaOrNull = TValue,
  >(component: Component<TValue, TStorage>, entity: Entity): ComponentData<TValue>;
  /**
   * Read component data into a caller-owned object without allocating (world-level guarded tier).
   * @param component - The component to read
   * @param entity - The entity to read
   * @param out - Object to overwrite with all component keys on success
   * @returns `true` when data was written; `false` for inactive entities, non-owners, and tag components
   * @throws {NotRegisteredError} - If the component is not registered
   */
  readDataInto(
    component: string,
    entity: Entity,
    out: Partial<ComponentData<SchemaOrNull>>,
  ): boolean;
  readDataInto<
    TValue extends SchemaOrNull,
    TStorage extends SchemaOrNull = TValue,
  >(
    component: Component<TValue, TStorage>,
    entity: Entity,
    out: Partial<ComponentData<TValue>>,
  ): boolean;
  /**
   * Check if a component is registered
   * @param component - The component to check
   * @returns `true` if the component is registered, `false` otherwise
   */
  isRegistered<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
  ): boolean;
  /**
   * Get the registered instance of a given component
   * @param component - The component to get the instance for
   * @returns The registered instance of the component or `undefined` if the component is not registered
   */
  getInstance(component: string): DynamicComponentInstance | undefined;
  getInstance<
    TValue extends SchemaOrNull,
    TStorage extends SchemaOrNull = TValue,
  >(component: Component<TValue, TStorage>): ComponentInstance<TValue, TStorage> | undefined;
  /**
   * Get the registered instance of a given component, throwing when it is not registered
   * @param component - The component to get the instance for
   * @returns The registered instance of the component
   * @throws {NotRegisteredError} - If the component is not registered
   */
  getInstanceOrThrow(component: string): DynamicComponentInstance;
  getInstanceOrThrow<
    TValue extends SchemaOrNull,
    TStorage extends SchemaOrNull = TValue,
  >(component: Component<TValue, TStorage>): ComponentInstance<TValue, TStorage>;
  /**
   * Mark an owning data component entity as changed.
   * @throws {EntityNotFoundError} - If the entity is inactive
   * @throws {NotRegisteredError} - If the component is not registered
   * @throws {ComponentDataError} - If the component has no data storage
   * @throws {ComponentOwnershipError} - If the active entity does not own the component
   */
  markChanged<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
    entity: Entity,
  ): void;
  /**
   * Iterate the entities that own a component
   * @param component - The component to get owners for
   * @returns A borrowed iterator of entities, valid until the next mutation or refresh
   * @throws {NotRegisteredError} - If the component is not registered
   */
  getOwners<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
  ): BorrowedEntityIterator;
  /**
   * Query for components
   * @param query - The query to use
   * @returns A Record of ComponentInstances by Component name
   */
  query(query: Query): Record<string, DynamicComponentInstance>;
  /**
   * Remove a component from an entity
   * @param component - The component to remove
   * @param entity - The entity to remove the component from
   * @remarks Active entities that do not own the component are skipped idempotently.
   * @throws {EntityNotFoundError} - If the entity is inactive
   * @throws {NotRegisteredError} - If the component is not registered
   */
  remove<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
    entity: Entity,
  ): void;
  /**
   * Remove a component from every entity in a dense query list
   * @param component - The component to remove
   * @param entities - The dense entity list to mutate
   * @returns The number of entities whose ownership changed
   * @remarks Preflights the full list before mutating; inactive entities and duplicate entity IDs leave ownership,
   * data, archetypes, changed state, and query caches unchanged. Active non-owners are skipped idempotently.
   * @throws {NotRegisteredError} - If the component is not registered
   * @throws {EntityNotFoundError} - If any entity is inactive
   */
  removeMany<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: Component<TValue, TStorage> | string,
    entities: QueryEntityList,
  ): number;
  /**
   * Set the data of a component for an entity (world-level guarded tier): validates, encodes and marks it changed
   * @param component - The component to set the data for
   * @param entity - The entity to set the data for
   * @param value - The data to set; omitted keys keep their current values (partial update)
   * @throws {EntityNotFoundError} - If the entity is inactive
   * @throws {NotRegisteredError} - If the component is not registered
   * @throws {ComponentDataError} - If the component has no data storage
   * @throws {ComponentOwnershipError} - If the active entity does not own the component
   */
  setData<TValue extends Exclude<SchemaOrNull, null>, TStorage extends Exclude<SchemaOrNull, null> = TValue>(
    component: Component<TValue, TStorage>,
    entity: Entity,
    value: Partial<ComponentValue<TValue>>,
  ): void;
};

/** A function that gets the registered instances (or `undefined`) of an array of Components. @internal */
export type ComponentInstanceGetter = (
  array: DynamicComponent[] | Readonly<DynamicComponent[]>,
) => (DynamicComponentInstance | undefined)[];

/** Internal dependencies supplied by a World to its QueryManager. */
export type QueryManagerDependencies = {
  /** Get registered component instances for a query's component definitions. */
  getInstances: ComponentInstanceGetter;
  /** Number of registered component instances in the world. */
  componentCount: number;
  /** Whether the owning world has completed initialization. */
  isInitialized(): boolean;
};
