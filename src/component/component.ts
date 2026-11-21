import { Partition, type PartitionSpec } from "@phughesmcr/partitionedbuffer";
import { $_COMPONENT_ID_KEY, $_PARTITION_KEY, FLOAT16_ARRAY, MAX_UINT32 } from "@/constants.ts";
import type {
  ComponentConstructor,
  ComponentPrivateMethods,
  ComponentSpec,
  DynamicComponent,
} from "@/types/component.ts";
import { fieldStorageConstructor, isFieldDescriptor } from "@/schema/field.ts";
import type { FieldSchema, SchemaOrNull } from "@/types/partitions.ts";
import { SpecError } from "@/errors.ts";
import { describeInvalidName, describeValue, isPositiveUint32 } from "@/utils.ts";

type ComponentSpecRuntime<TStorage extends SchemaOrNull> = {
  name: string;
  schema?: FieldSchema<TStorage> | null;
  maxOwners?: number | null;
};

/**
 * Typed-array constructors a component column may use: numeric, number-addressed storage only.
 * BigInt64Array / BigUint64Array (bigint-valued) are rejected at validation instead of failing later at world construction.
 */
const SUPPORTED_COLUMN_CONSTRUCTORS: ReadonlySet<unknown> = new Set<unknown>([
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  ...(FLOAT16_ARRAY ? [FLOAT16_ARRAY] : []),
]);

/**
 * Reject PartitionedBuffer's `[Ctor, initial]` column tuple, which Miski does not support.
 * @param owner - Spec kind and name for the message, e.g. `component "position"`
 * @param schema - The declared schema (ignored unless it is an object)
 * @throws {SpecError} If any column is declared as an array
 */
export function assertNoTupleColumns(owner: string, schema: unknown): void {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return;
  for (const key of Object.keys(schema)) {
    if (Array.isArray((schema as Record<string, unknown>)[key])) {
      throw new SpecError(
        `Invalid ${owner} schema: column "${key}" uses the [Ctor, initial] tuple form, which is not supported. ` +
          "Declare the bare typed-array constructor (e.g. Float32Array); numeric columns start at 0.",
      );
    }
  }
}

/** @returns `true` if `constructor` is a typed-array constructor supported for component columns */
export function isSupportedColumnConstructor(constructor: unknown): boolean {
  return SUPPORTED_COLUMN_CONSTRUCTORS.has(constructor);
}

/** What one walk over a declared schema finds; see {@link analyzeSchema}. */
type SchemaAnalysis = {
  /** Why the schema is invalid for a component, naming the offending property and rule, or `null` if it is valid. */
  readonly error: string | null;
  /**
   * The schema handed to the partitioned buffer: the declared schema when it has no `field.*` entries; otherwise the
   * numeric columns plus the typed column backing each lowered field (bool / enum / entity), in declaration order,
   * or `null` when no typed column remains. String and object fields are stored outside the buffer.
   */
  readonly physical: unknown;
};

/** Schema property names the storage proxy uses for its cursor. */
const CURSOR_NAMES: readonly string[] = ["entity", "slot"];

/** Numeric column names follow PartitionedBuffer's reserved set alone (no Miski extras). */
const NO_EXTRA_RESERVED: readonly string[] = [];

function malformed(error: string): SchemaAnalysis {
  return { error, physical: null };
}

/**
 * Validate a declared schema and build its physical schema in one walk over its entries.
 * Numeric column names follow PartitionedBuffer's naming rule, `field.*` names Miski's stricter one.
 * Rule precedence: the first malformed property, then the first unsupported typed array, then a cursor name.
 * @param schema - The declared schema (any value)
 */
function analyzeSchema(schema: unknown): SchemaAnalysis {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    return malformed(
      `schema must be an object of typed-array constructors and field.* descriptors, got ${describeValue(schema)}`,
    );
  }
  const declared = schema as Record<string, unknown>;
  const keys = Object.keys(declared);
  if (keys.length === 0) return malformed("schema must declare at least one property; omit it for a tag component");
  const physical: Record<string, unknown> = {};
  let physicalCount = 0;
  let hasFields = false;
  let unsupportedKey: string | undefined;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const property = declared[key];
    if (isFieldDescriptor(property)) {
      const nameError = describeInvalidName("schema property", key);
      if (nameError !== null) return malformed(nameError);
      hasFields = true;
      const Ctor = fieldStorageConstructor(property);
      if (Ctor === null) continue;
      physical[key] = Ctor;
    } else {
      const nameError = describeInvalidName("schema property", key, NO_EXTRA_RESERVED);
      if (nameError !== null) return malformed(nameError);
      // A typed-array constructor owns `BYTES_PER_ELEMENT`; Miski supports only the number-valued ones.
      if (typeof property !== "function" || !Object.hasOwn(property, "BYTES_PER_ELEMENT")) {
        return malformed(
          `schema property ${describeValue(key)} must be a typed-array constructor or a field.* descriptor, ` +
            `got ${describeValue(property)}`,
        );
      }
      if (!isSupportedColumnConstructor(property)) unsupportedKey ??= key;
      physical[key] = property;
    }
    physicalCount++;
  }
  if (unsupportedKey !== undefined) {
    return malformed(
      `column "${unsupportedKey}" must use a number-valued typed array ` +
        "(Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, " +
        "Float16Array, Float32Array, Float64Array)",
    );
  }
  for (const name of CURSOR_NAMES) {
    if (Object.hasOwn(schema, name)) {
      return malformed(`schema property "${name}" is reserved for the storage proxy cursor (entity, slot)`);
    }
  }
  return { error: null, physical: !hasFields ? schema : physicalCount === 0 ? null : physical };
}

/**
 * Explain why a spec's name or owner cap is invalid; its schema is checked separately.
 * @param spec - The spec (any value)
 * @param kind - What the spec defines, for the message: `component`, `relation`, `tag`
 * @returns the reason, or `null` if the name and owner cap are valid
 */
function describeSpecHeaderError(spec: unknown, kind: string): string | null {
  if (!spec || typeof spec !== "object") return `expected an object, got ${describeValue(spec)}`;
  const s = spec as ComponentSpecRuntime<SchemaOrNull>;
  const nameError = describeInvalidName(`${kind} name`, s.name);
  if (nameError !== null) return nameError;
  if (s.maxOwners != null && !isPositiveUint32(s.maxOwners)) {
    return `maxOwners must be a positive integer no greater than ${MAX_UINT32}, got ${describeValue(s.maxOwners)}`;
  }
  return null;
}

/**
 * Explain why a component specification is invalid.
 * @param spec - The component's specification (any value)
 * @param kind - What the spec defines, for the message (default `component`)
 * @returns the offending name, key or option and the rule it broke, or `null` if the spec is valid
 */
export function validateComponentSpec(spec: unknown, kind = "component"): string | null {
  const headerError = describeSpecHeaderError(spec, kind);
  if (headerError !== null) return headerError;
  const schema = (spec as ComponentSpecRuntime<SchemaOrNull>).schema;
  return schema ? analyzeSchema(schema).error : null;
}

/**
 * Component specification type guard.
 * @param spec - The component's specification.
 * @returns `true` if the spec is valid, `false` otherwise
 */
export function isValidComponentSpec<
  TValue extends SchemaOrNull,
  TStorage extends SchemaOrNull = TValue,
>(spec: unknown): spec is ComponentSpec<TValue, TStorage> {
  return validateComponentSpec(spec) === null;
}

/** Component type guard */
function isComponent(component: unknown): component is DynamicComponent {
  return !!(component && component instanceof ComponentRuntime);
}

/** Checks if a value is an array of Components */
export function isValidComponentArray(array: unknown): array is Array<DynamicComponent> {
  if (!Array.isArray(array)) return false;
  for (let i = 0; i < array.length; i++) {
    if (!isComponent(array[i])) return false;
  }
  return true;
}

/**
 * Component implementation used by the {@link Component} constructor.
 *
 * Prefer importing {@link Component} - construct overloads live on that value so
 * bare `new Component({ schema })` infers storage instead of collapsing to `never`.
 */
class ComponentRuntime<
  TValue extends SchemaOrNull = null,
  TStorage extends SchemaOrNull = TValue,
> implements ComponentPrivateMethods<TStorage> {
  /** Next stable id for component definitions */
  static #nextId = 0;

  /** Stable id for this component definition */
  readonly #id: number;

  /** The component's storage partition */
  readonly #partition: Partition<TStorage>;

  /** `true` if the component has no schema */
  readonly #isTag: boolean;

  /** The declared (logical) schema, including `field.*` descriptors */
  readonly #schema: FieldSchema<TStorage> | null;

  /**
   * Create a new component.
   * @param spec - The component's specification.
   * @throws {SpecError} - If a column uses the unsupported `[Ctor, initial]` tuple form
   * @throws {SpecError} - If the spec is otherwise invalid; the message names the offending option or property
   */
  constructor(spec: ComponentSpec<TValue, TStorage>) {
    const declared = (spec ?? {}) as { name?: unknown; schema?: unknown };
    const declaredSchema = declared.schema;
    const analysis = declaredSchema ? analyzeSchema(declaredSchema) : undefined;
    const error = describeSpecHeaderError(spec, "component") ?? analysis?.error ?? null;
    if (error !== null) {
      assertNoTupleColumns(`component "${String(declared.name)}"`, declaredSchema);
      throw new SpecError(`Invalid component specification: ${error}`);
    }
    const runtimeSpec = spec as ComponentSpecRuntime<TStorage>;

    this.#id = ComponentRuntime.#nextId++;
    const schema = runtimeSpec.schema ?? null;
    this.#partition = new Partition<TStorage>({
      name: runtimeSpec.name,
      schema: analysis === undefined ? schema : analysis.physical,
      maxOwners: runtimeSpec.maxOwners ?? null,
    } as unknown as PartitionSpec<TStorage>);

    this.#schema = schema;
    this.#isTag = !schema;
  }

  /** The maximum number of entities able to equip this component per world */
  get maxOwners(): number | null {
    return this.#partition.maxOwners;
  }

  /** The component's label */
  get name(): string {
    return this.#partition.name;
  }

  /** The component's declared property definitions, including `field.*` descriptors */
  get schema(): FieldSchema<TStorage> | null {
    return this.#schema;
  }

  /** Bytes one entity occupies in the world buffer (string / object fields are stored outside it) */
  get size(): number {
    return this.#partition.size;
  }

  /** Whether this component is a tag component with no data schema. */
  get isTag(): boolean {
    return this.#isTag;
  }

  /** Runtime string tag used by `Object.prototype.toString`. */
  get [Symbol.toStringTag](): string {
    return "Component";
  }

  /** Internal stable id for this component definition. */
  get [$_COMPONENT_ID_KEY](): number {
    return this.#id;
  }

  /** Internal partition definition used to allocate world-local storage. */
  get [$_PARTITION_KEY](): Partition<TStorage> {
    return this.#partition;
  }
}

/**
 * A Component is a collection of properties that are stored in a world.
 *
 * Construct overloads: tag specs, bare `{ schema }` (infers storage), or
 * explicit `ComponentSpec` / dual generics for branded writes.
 */
export interface Component<
  TValue extends SchemaOrNull = null,
  TStorage extends SchemaOrNull = TValue,
> extends ComponentPrivateMethods<TStorage> {
  /** The maximum number of owners allowed in each world. */
  readonly maxOwners: number | null;
  /** The component's label. */
  readonly name: string;
  /** The declared columns: typed-array constructors and `field.*` descriptors. */
  readonly schema: FieldSchema<TStorage> | null;
  /** Bytes one entity occupies in the world buffer (string / object fields are stored outside it). */
  readonly size: number;
  /** Whether the component has no data fields. */
  readonly isTag: boolean;
  /** Runtime string tag. */
  readonly [Symbol.toStringTag]: string;
  /** Preserve the value shape for typed component consumers. */
  readonly __valueType?: TValue;
}

/** A Component is a collection of properties that are stored in a world */
export const Component: ComponentConstructor = ComponentRuntime as unknown as ComponentConstructor;
