import { $_RESTORE_HOST_KEY } from "@/constants.ts";
import { CapacityError } from "@/errors.ts";
import type { RestoreHost } from "@/types/component.ts";
import type { ArchetypeManager } from "@/archetype/archetype-manager.ts";
import type { Component } from "@/component/component.ts";
import type { ComponentManager } from "@/component/component-manager.ts";
import type { EntityManager } from "@/entity/entity-manager.ts";
import type { QueryManager } from "@/query/query-manager.ts";
import type { SystemManager } from "@/system/system-manager.ts";
import type { Query } from "@/query/query.ts";
import type { DynamicComponent } from "@/types/component.ts";
import type { Entity, QueryEntityList, SlotIndex } from "@/entity/entity.ts";
import type { ComponentData, ComponentValue, SchemaOrNull } from "@/types/partitions.ts";
import type {
  ComponentBundle,
  ComponentBundleEntryInput,
  WorldAPIResult,
  WorldComponentAPI,
  WorldEntityAPI,
  WorldSystemAPI,
} from "@/types/world-api.ts";
import type { WorldMutations } from "./world-mutations.ts";
import type { PrefabSpawner } from "@/prefab/prefab-spawner.ts";
import type { Prefab } from "@/prefab/prefab.ts";

type ComponentReference<
  TValue extends SchemaOrNull,
  TStorage extends SchemaOrNull = TValue,
> = Component<TValue, TStorage> | string;

type ComponentDataInput<TValue extends SchemaOrNull> = Partial<Record<keyof TValue, number>>;

/** Mutation methods the public API facades invoke via {@link WorldMutations}. */
type WorldApiMutations = Pick<
  WorldMutations,
  | "addComponentToEntity"
  | "addComponentToEntities"
  | "addBundleToEntity"
  | "removeComponentFromEntity"
  | "removeComponentFromEntities"
  | "createEntity"
  | "createEntityAt"
  | "createEntityWithBundle"
>;

/**
 * Host surface required to build the public World API facades.
 * World supplies managers, mutations, and bound query/snapshot helpers.
 */
export type WorldApiHost = {
  assertInitialized(): void;
  assertSystemRegistrationAvailable(): void;

  readonly archetypeManager: ArchetypeManager;
  readonly componentManager: ComponentManager;
  readonly entityManager: EntityManager;
  readonly queryManager: QueryManager;
  readonly systemManager: SystemManager;
  readonly mutations: WorldApiMutations;
  readonly prefabs: PrefabSpawner;

  getComponentEntityData<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: ComponentReference<TValue, TStorage>,
    entity: Entity,
  ): ComponentData<TValue>;
  readComponentEntityData<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: ComponentReference<TValue, TStorage>,
    entity: Entity,
  ): ComponentData<TValue> | undefined;
  readComponentEntityDataInto<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: ComponentReference<TValue, TStorage>,
    entity: Entity,
    out: Partial<ComponentData<TValue>>,
  ): boolean;
  markComponentChanged<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: ComponentReference<TValue, TStorage>,
    entity: Entity,
  ): void;
  setComponentEntityData<TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
    component: ComponentReference<TValue, TStorage>,
    entity: Entity,
    value: ComponentDataInput<TValue>,
  ): void;
  destroyEntity(entity: Entity): void;

  copyEntityList(list: QueryEntityList): Entity[];
  queryArchetypeEntered(query: Query): IterableIterator<Entity>;
  queryArchetypeExited(query: Query): IterableIterator<Entity>;
};

/** Build the public World API objects from a host. */
export function constructWorldAPIs(host: WorldApiHost): WorldAPIResult {
  return {
    components: constructComponentAPI(host),
    entities: constructEntityAPI(host),
    systems: constructSystemAPI(host),
  };
}

function constructComponentAPI(host: WorldApiHost): WorldComponentAPI {
  return {
    count: host.componentManager.count,
    registry: host.componentManager.registry,
    add: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entity: Entity,
      data?: Partial<ComponentValue<TValue>> | undefined,
    ) => {
      host.assertInitialized();
      // ComponentValue<T> values are always numeric; storage internals speak plain numbers.
      host.mutations.addComponentToEntity(component, entity, data as ComponentDataInput<TValue> | undefined);
    },
    addMany: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entities: QueryEntityList,
      data?: Partial<ComponentValue<TValue>> | undefined,
    ) => {
      host.assertInitialized();
      return host.mutations.addComponentToEntities(
        component,
        entities,
        data as ComponentDataInput<TValue> | undefined,
      );
    },
    addBundle: <const TBundle extends readonly ComponentBundleEntryInput[]>(
      entity: Entity,
      bundle: TBundle & ComponentBundle<TBundle>,
    ) => {
      host.assertInitialized();
      host.mutations.addBundleToEntity(entity, bundle);
    },
    has: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entity: Entity,
    ) => host.componentManager.entityOwnsInstance(host.componentManager.getInstanceOrThrow(component), entity),
    getChanged: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
    ) => host.componentManager.getChanged(component),
    isDirty: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entity: Entity,
    ) => {
      host.assertInitialized();
      return host.componentManager.getInstanceOrThrow(component).isDirty(entity);
    },
    clearDirty: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entity?: Entity,
    ) => {
      host.assertInitialized();
      host.componentManager.getInstanceOrThrow(component).clearDirty(entity);
    },
    getDirty: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
    ) => {
      host.assertInitialized();
      return host.componentManager.getDirty(component);
    },
    collectDirty: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      shadow: readonly ArrayLike<number>[],
      out: { readonly length: number; [index: number]: number },
    ) => {
      host.assertInitialized();
      return host.componentManager.collectDirty(component, shadow, out);
    },
    getData: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entity: Entity,
    ) => host.readComponentEntityData(component, entity),
    getDataOrThrow: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entity: Entity,
    ) => host.getComponentEntityData(component, entity),
    readDataInto: <
      TValue extends SchemaOrNull,
      TStorage extends SchemaOrNull = TValue,
    >(
      component: ComponentReference<TValue, TStorage>,
      entity: Entity,
      out: Partial<ComponentData<TValue>>,
    ) => host.readComponentEntityDataInto(component, entity, out),
    getInstance: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
    ) => host.componentManager.getInstance(component),
    getInstanceOrThrow: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
    ) => host.componentManager.getInstanceOrThrow(component),
    getOwners: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
    ) => host.componentManager.getOwners(component),
    isRegistered: (component: DynamicComponent | string) => host.componentManager.isRegistered(component),
    markChanged: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entity: Entity,
    ) => {
      host.assertInitialized();
      host.markComponentChanged(component, entity);
    },
    query: (query: Query) => {
      host.assertInitialized();
      return host.queryManager.components(query);
    },
    remove: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entity: Entity,
    ) => {
      host.assertInitialized();
      host.mutations.removeComponentFromEntity(component, entity);
    },
    removeMany: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entities: QueryEntityList,
    ) => {
      host.assertInitialized();
      return host.mutations.removeComponentFromEntities(component, entities);
    },
    setData: <TValue extends SchemaOrNull, TStorage extends SchemaOrNull = TValue>(
      component: ComponentReference<TValue, TStorage>,
      entity: Entity,
      value: Partial<ComponentValue<TValue>>,
    ) => {
      host.assertInitialized();
      // ComponentValue<T> values are always numeric; storage internals speak plain numbers.
      host.setComponentEntityData(component, entity, value as ComponentDataInput<TValue>);
    },
  };
}

function constructEntityAPI(
  host: WorldApiHost,
): WorldEntityAPI & { readonly [$_RESTORE_HOST_KEY]: RestoreHost } {
  return {
    capacity: host.entityManager.capacity,
    create: (bundle?: readonly ComponentBundleEntryInput[]) => {
      host.assertInitialized();
      return bundle === undefined ?
        host.mutations.createEntity() :
        host.mutations.createEntityWithBundle(bundle, false);
    },
    createOrThrow: (bundle?: readonly ComponentBundleEntryInput[]) => {
      host.assertInitialized();
      if (bundle !== undefined) return host.mutations.createEntityWithBundle(bundle, true)!;
      const entity = host.mutations.createEntity();
      if (entity === undefined) {
        throw new CapacityError(`World is at capacity (${host.entityManager.capacity} entities).`);
      }
      return entity;
    },
    createAt: (slot: SlotIndex, bundle?: readonly ComponentBundleEntryInput[]) => {
      host.assertInitialized();
      return host.mutations.createEntityAt(slot, bundle);
    },
    onCreate: (listener: (slot: number) => void) => host.entityManager.onCreate(listener),
    setReuseVeto: (veto: ((slot: number) => boolean) | null) => {
      host.assertInitialized();
      host.entityManager.setReuseVeto(veto);
    },
    instantiate: (prefab: Prefab, overrides?: readonly ComponentBundleEntryInput[]) => {
      host.assertInitialized();
      return host.prefabs.instantiate(prefab, overrides, false);
    },
    instantiateOrThrow: (prefab: Prefab, overrides?: readonly ComponentBundleEntryInput[]) => {
      host.assertInitialized();
      return host.prefabs.instantiate(prefab, overrides, true)!;
    },
    instantiateMany: (prefab: Prefab, count: number, overrides?: readonly ComponentBundleEntryInput[]) => {
      host.assertInitialized();
      return host.prefabs.instantiateMany(prefab, count, overrides, false);
    },
    instantiateManyOrThrow: (prefab: Prefab, count: number, overrides?: readonly ComponentBundleEntryInput[]) => {
      host.assertInitialized();
      return host.prefabs.instantiateMany(prefab, count, overrides, true)!;
    },
    destroy: (entity: Entity) => {
      host.assertInitialized();
      host.destroyEntity(entity);
    },
    getActive: (startSlot?: SlotIndex, endSlot?: SlotIndex) => host.entityManager.getActive(startSlot, endSlot),
    get highWater(): number {
      return host.entityManager.highWater;
    },
    inSlotOrder: () => host.entityManager.inSlotOrder(),
    getActiveCount: () => host.entityManager.getActiveCount(),
    getAvailableCount: () => host.entityManager.getAvailableCount(),
    isActive: (entity: Entity) => host.entityManager.isActive(entity),
    isEmpty: (entity: Entity) => host.archetypeManager.isEntityInRoot(entity),
    query: (query: Query) => {
      host.assertInitialized();
      return host.queryManager.entities(query);
    },
    queryList: (query: Query) => {
      host.assertInitialized();
      return host.queryManager.entityList(query);
    },
    queryEntered: (query: Query) => {
      host.assertInitialized();
      return host.queryArchetypeEntered(query);
    },
    queryExited: (query: Query) => {
      host.assertInitialized();
      return host.queryArchetypeExited(query);
    },
    toArray: (list: QueryEntityList) => host.copyEntityList(list),
    // What a `SlotBuffer` in a `SnapshotRing` needs from the world; not part of the public type. Kept last: a computed
    // key ahead of the others stops V8 shaping the literal in one step.
    [$_RESTORE_HOST_KEY]: host.entityManager,
  };
}

function constructSystemAPI(host: WorldApiHost): WorldSystemAPI {
  const systemManager = host.systemManager;
  return {
    get registry() {
      return systemManager.registry;
    },
    register: (system) => {
      host.assertSystemRegistrationAvailable();
      return host.systemManager.register(system);
    },
    get: ((system: string) => host.systemManager.get(system)) as WorldSystemAPI["get"],
    has: (system) => host.systemManager.has(system),
    // Async so that every failure, including world-state checks, surfaces as a rejected promise.
    destroy: async (system) => {
      host.assertSystemRegistrationAvailable();
      return await host.systemManager.destroy(system, false);
    },
    destroyOrThrow: async (system) => {
      host.assertSystemRegistrationAvailable();
      await host.systemManager.destroy(system, true);
    },
  };
}
