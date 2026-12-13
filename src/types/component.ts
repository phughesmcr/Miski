import type { Partition } from "@phughesmcr/partitionedbuffer";

import type { $_COMPONENT_ID_KEY, $_PARTITION_KEY } from "@/constants.ts";
import type { ComponentInstance } from "@/component/component-instance.ts";
import type { ColumnWriter } from "@/component/storage-proxy.ts";
import type { SlotSet } from "@/component/slot-set.ts";
import type { Component } from "@/component/component.ts";
import type { Entity } from "@/entity/entity.ts";
import type {
  ComponentFieldSpec,
  ComponentStorage,
  FieldSchema,
  SchemaOrNull,
  StorageProxyWithProperties,
} from "@/types/partitions.ts";

/** A component definition whose value/storage shape is only known dynamically. */
export type DynamicComponent = Component<SchemaOrNull, SchemaOrNull>;

/** A component instance whose schema is only known dynamically. */
export type DynamicComponentInstance = ComponentInstance<SchemaOrNull, SchemaOrNull>;

/** A Record of ComponentInstances by Component name */
export type ComponentRecord<T extends SchemaOrNull = SchemaOrNull> = Record<string, ComponentInstance<T, T>>;

/** A keyed map of component definitions used by typed query specs. */
export type ComponentMap = Readonly<Record<string, DynamicComponent>>;

/** Convert a keyed Component map into the world-local ComponentInstance record for that map. */
export type ComponentInstances<TMap extends ComponentMap> = {
  readonly [K in keyof TMap]: TMap[K] extends Component<infer TValue, infer TStorage> ?
    TValue extends SchemaOrNull ? TStorage extends SchemaOrNull ? ComponentInstance<TValue, TStorage> : never :
    never :
    never;
};

/** Spec for a tag component (no data schema). */
export type TagComponentSpec = {
  /** The component's label */
  name: string;
  /** Tags omit schema (or pass null explicitly). */
  schema?: null;
  /**
   * The maximum number of entities able to equip this component per world.
   *
   * __Warning__: use this only where memory use is a concern, performance will be worse.
   */
  maxOwners?: number | null;
};

/**
 * Spec for a data component whose value shape matches storage.
 *
 * Used by the bare `new Component({ schema })` construct overload so TypeScript
 * can infer `Component<TStorage, TStorage>` without an explicit generic.
 *
 * `schema` is the raw property map (not `Schema<TStorage>`) so constructors like
 * `Float32Array` and `field.*` descriptors are preserved instead of widening to `SchemaProperty` / `unknown`.
 */
export type InferredDataComponentSpec<TStorage extends Record<string, ComponentFieldSpec>> = {
  /** The component's label */
  name: string;
  /** The component's property definitions */
  schema: TStorage;
  /**
   * The maximum number of entities able to equip this component per world.
   *
   * __Warning__: use this only where memory use is a concern, performance will be worse.
   */
  maxOwners?: number | null;
};

/** The Component's constructor specification */
export type ComponentSpec<
  TValue extends SchemaOrNull = null,
  TStorage extends SchemaOrNull = TValue,
> =
  & (
    [TValue, TStorage] extends [null, null] ? unknown :
      TValue extends null ? never :
      TStorage extends null ? never :
      [
        Exclude<keyof TValue, keyof TStorage> | Exclude<keyof TStorage, keyof TValue>,
      ] extends [never] ? TValue extends object ? {
            [K in keyof TValue]: TValue[K] extends number | ComponentFieldSpec ? true : false;
          }[keyof TValue] extends false ? never : unknown :
        never :
      never
  )
  & {
    /** The component's label */
    name: string;

    /**
     * The maximum number of entities able to equip this component per world.
     *
     * __Warning__: use this only where memory use is a concern, performance will be worse.
     */
    maxOwners?: number | null;
  }
  & (TStorage extends null ? {
      /** No schema for tag components */
      schema?: null;
    } :
    {
      /** The component's property definitions */
      schema: FieldSchema<TStorage>;
    });

/**
 * Construct signatures for {@link Component}.
 *
 * Mirrors {@link QueryConstructor}: class type-params alone cannot rebind
 * `TValue` from a bare `{ schema }` argument (it stays at the `null` default
 * while `TStorage` is inferred, and {@link ComponentSpec} collapses to `never`).
 */
export interface ComponentConstructor {
  /** Create a tag component (no schema). */
  new (spec: TagComponentSpec): Component<null, null>;

  /**
   * Create a data component, inferring storage (and matching value shape) from `schema`.
   *
   * Prefer this for the common SoA case: `new Component({ name, schema: { x: Float32Array } })`.
   */
  new <TStorage extends Record<string, ComponentFieldSpec>>(
    spec: InferredDataComponentSpec<TStorage>,
  ): Component<TStorage, TStorage>;

  /**
   * Create a component with an explicit value and/or storage shape
   * (branded writes, dual generics, or documented `Component<Vec2>` form).
   */
  new <
    TValue extends SchemaOrNull,
    TStorage extends SchemaOrNull = TValue,
  >(spec: ComponentSpec<TValue, TStorage>): Component<TValue, TStorage>;
}

/**
 * @internal
 * The private methods of a Component
 */
export interface ComponentPrivateMethods<TStorage> {
  /** The stable id of the Component definition */
  readonly [$_COMPONENT_ID_KEY]: number;
  /** The Partition object of the Component */
  readonly [$_PARTITION_KEY]: Partition<TStorage>;
}

/** What engine code that writes columns directly (`SnapshotRing`) needs from the owning world. @internal */
export type RestoreHost = {
  /** One past the highest slot issued since the last world restore. */
  readonly highWater: number;
  /** The highest `highWater` the world has had: rows at or above it have never belonged to an entity. */
  readonly peakHighWater: number;
  /** @throws {WorldStateError} - While the reuse veto is running */
  assertNotInReuseVeto(): void;
};

/** The specification for a ComponentInstance */
export type ComponentInstanceSpec<
  TValue extends SchemaOrNull,
  TStorage extends SchemaOrNull = TValue,
> = {
  /** The unique identifier of the ComponentInstance */
  id: number;
  /** Direct ownership check */
  has(entity: Entity): boolean;
  /** Ownership-guarded changed marker */
  markChanged(entity: Entity): boolean;
  /** Sticky dirty slots: omitted when the world did not enable them, `null` for tags */
  dirty?: SlotSet | null;
  /** Optional revision provider */
  getRevision?: () => number;
  /** Optional owning-world view for raw restores */
  restoreHost?: RestoreHost;
  /**
   * Optional raw-restore tracker: marks the flagged owner slots below `end` changed, clears the flags and bumps the
   * revision
   */
  trackRestore?: (slots: Uint8Array, end: number) => void;
  /** Decode one raw cell for guarded reads; omitted when every column is numeric */
  decode?: (key: string, raw: unknown) => unknown;
  /** Shared per-column writers used by `set` and the proxy; `null` for tag components */
  writers: TStorage extends null ? null : Readonly<Record<string, ColumnWriter>>;
  /** The world's entity capacity */
  capacity: number;
  /** The StorageProxy of the ComponentInstance */
  proxy: TStorage extends null ? null : StorageProxyWithProperties<TValue>;
  /** The storage of the ComponentInstance */
  storage: TStorage extends null ? null : ComponentStorage<TStorage>;
  /** The Component of the ComponentInstance */
  type: Component<TValue, TStorage>;
};
