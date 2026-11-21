/// <reference lib="deno.ns" />

import { isValidName as isValidPartitionName } from "@phughesmcr/partitionedbuffer";
import { compileComponentSchema, Component, field, Query, Relation, SpecError, System } from "../mod.ts";
import { PARTITION_RESERVED_NAMES, VALID_NAME_PATTERN } from "../src/constants.ts";
import { isValidComponentSpec, validateComponentSpec } from "../src/component/component.ts";
import { describeInvalidName, describeValue } from "../src/utils.ts";
import { assert, assertEquals, assertThrows } from "./helpers.ts";
import { tagComponent } from "./fixtures.ts";

/** The message a throwing call raises, asserting it is a SpecError. */
function specErrorMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    assert(error instanceof SpecError, `Expected SpecError, got ${String(error)}`);
    return (error as Error).message;
  }
  throw new Error("Expected SpecError to be thrown");
}

Deno.test("a reserved schema property name is named in the error (the Hive `size` regression)", () => {
  const message = specErrorMessage(() => new Component({ name: "sprite", schema: { size: Float32Array } }));
  assert(
    message.startsWith('Invalid component specification: schema property "size" is a reserved name (reserved: '),
    `Got "${message}"`,
  );
  for (const reserved of ["size", "maxEntities", "isTag", "get", "set", "deleteProperty", "toString"]) {
    assert(message.includes(reserved), `The reserved list mentions ${reserved}: "${message}"`);
  }
  // Every reserved name gets the same reason, for numeric columns and field.* descriptors alike.
  for (const name of [...PARTITION_RESERVED_NAMES, "constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const schema = JSON.parse(`{"${name}": 0}`) as Record<string, unknown>;
    schema[name] = Uint8Array;
    assertThrows(
      () => new Component({ name: "c", schema: schema as never }),
      SpecError,
      `"${name}" is a reserved name`,
    );
    schema[name] = field.bool();
    assertThrows(
      () => new Component({ name: "c", schema: schema as never }),
      SpecError,
      `"${name}" is a reserved name`,
    );
  }
});

Deno.test("each component spec failure names its rule", () => {
  const cases: Array<[string, unknown, string]> = [
    ["not an object", 5, "Invalid component specification: expected an object, got 5"],
    ["name not a string", { name: 7 }, "Invalid component specification: component name must be a string, got 7"],
    ["empty name", { name: "  " }, 'Invalid component specification: component name "  " must not be empty'],
    [
      "name over 255 characters",
      { name: "a".repeat(300) },
      `Invalid component specification: component name "${"a".repeat(64)}..." must be at most 255 characters, got 300`,
    ],
    [
      "name breaking the pattern",
      { name: "1abc" },
      `Invalid component specification: component name "1abc" must match ${VALID_NAME_PATTERN}`,
    ],
    [
      "maxOwners of 0",
      { name: "player", maxOwners: 0 },
      "Invalid component specification: maxOwners must be a positive integer no greater than 4294967295, got 0",
    ],
    [
      "fractional maxOwners",
      { name: "player", maxOwners: 1.5 },
      "Invalid component specification: maxOwners must be a positive integer no greater than 4294967295, got 1.5",
    ],
    [
      "schema not an object",
      { name: "c", schema: "x" },
      'Invalid component specification: schema must be an object of typed-array constructors and field.* descriptors, got "x"',
    ],
    [
      "empty schema",
      { name: "c", schema: {} },
      "Invalid component specification: schema must declare at least one property; omit it for a tag component",
    ],
    [
      "schema property breaking the pattern",
      { name: "c", schema: { "x-y": Float32Array } },
      `Invalid component specification: schema property "x-y" must match ${VALID_NAME_PATTERN}`,
    ],
    [
      "schema property that is not a typed array",
      { name: "c", schema: { x: Number } },
      'Invalid component specification: schema property "x" must be a typed-array constructor or a field.* descriptor, got a function',
    ],
    [
      "unsupported typed array",
      { name: "c", schema: { x: BigInt64Array } },
      'Invalid component specification: column "x" must use a number-valued typed array',
    ],
    [
      "cursor name",
      { name: "c", schema: { slot: Uint32Array } },
      'Invalid component specification: schema property "slot" is reserved for the storage proxy cursor (entity, slot)',
    ],
  ];
  for (const [label, spec, expected] of cases) {
    const message = specErrorMessage(() => new Component(spec as never));
    assert(message.startsWith(expected), `${label}: expected "${expected}", got "${message}"`);
    assert(!isValidComponentSpec(spec), `${label}: the boolean guard agrees`);
  }
});

Deno.test("the name and maxOwners are reported before schema problems, and a tuple column before either", () => {
  assertThrows(
    () => new Component({ name: "1abc", schema: { x: BigInt64Array } } as never),
    SpecError,
    'component name "1abc" must match',
  );
  assertThrows(
    () => new Component({ name: "c", maxOwners: 0, schema: { size: Float32Array } }),
    SpecError,
    "maxOwners must be a positive integer",
  );
  assertThrows(
    () => new Component({ name: "c", schema: { "x-y": Float32Array, "w": BigInt64Array } } as never),
    SpecError,
    'schema property "x-y" must match',
  );
  assertThrows(
    () => new Component({ name: "1abc", schema: { v: [Float32Array, 0] } } as never),
    SpecError,
    "tuple form",
  );
});

Deno.test("Miski's own reserved names apply to component names and field keys, not numeric columns", () => {
  assertThrows(() => new Component({ name: "id" }), SpecError, 'component name "id" is a reserved name');
  assertThrows(
    () => new Component({ name: "c", schema: { id: field.entity() } }),
    SpecError,
    'schema property "id" is a reserved name',
  );
  const numericId = new Component({ name: "c", schema: { id: Uint32Array } });
  assertEquals(numericId.name, "c", "A numeric column named id is allowed");
});

Deno.test("validateComponentSpec returns null exactly when the boolean guard accepts", () => {
  const specs: unknown[] = [
    { name: "ok" },
    { name: "ok", maxOwners: 3 },
    { name: "ok", schema: { x: Float32Array, tag: field.string() } },
    { name: " padded " },
    { name: "ok", schema: null },
    { name: "size" },
    { name: "ok", schema: { entity: field.entity() } },
  ];
  for (const spec of specs) {
    const reason = validateComponentSpec(spec);
    assertEquals(reason === null, isValidComponentSpec(spec), `Guard and reason agree for ${JSON.stringify(spec)}`);
  }
  assertEquals(validateComponentSpec({ name: "ok" }), null, "A valid tag spec has no reason");
});

Deno.test("the mirrored reserved names are all rejected by PartitionedBuffer", () => {
  for (const name of [...PARTITION_RESERVED_NAMES, ...Object.getOwnPropertyNames(Object.prototype)]) {
    assert(!isValidPartitionName(name), `PartitionedBuffer rejects "${name}"`);
    assert(describeInvalidName("name", name, [])?.includes("is a reserved name") === true, `"${name}" is classified`);
  }
  assertEquals(describeInvalidName("name", "fine", []), null, "A valid name has no reason");
});

Deno.test("describeValue never throws and truncates long strings", () => {
  assertEquals(describeValue(Symbol("s")), "Symbol(s)", "symbol");
  assertEquals(describeValue(Object.create(null)), "an object", "null-prototype object");
  assertEquals(describeValue(10n), "10n", "bigint");
  assertEquals(describeValue([1]), "an array", "array");
  assertEquals(describeValue(undefined), "undefined", "undefined");
  assertEquals(describeValue("x".repeat(100)).length, 64 + 5, "64 characters, an ellipsis and quotes");
});

Deno.test("compiled schemas, relations and systems name the faulty option", () => {
  assertThrows(
    () => compileComponentSchema({ Sprite: { size: Float32Array } }),
    SpecError,
    'Invalid component specification for "Sprite": schema property "size" is a reserved name',
  );
  assertThrows(
    () => compileComponentSchema({ "1Bad": { x: Float32Array } }),
    SpecError,
    'component name "1Bad" must match',
  );
  assertThrows(
    () => compileComponentSchema({}, { "bad tag": true }),
    SpecError,
    'Invalid component specification: tag name "bad tag" must match',
  );
  assertThrows(
    () => new Relation({ name: "1abc" }),
    SpecError,
    'Invalid relation specification: relation name "1abc" must match',
  );
  assertThrows(
    () => new Relation({ name: "r", schema: { size: Float32Array } as never }),
    SpecError,
    'Invalid relation specification: schema property "size" is a reserved name',
  );

  const query = new Query({ all: [tagComponent("tag")] });
  const callback = (): void => {};
  const cases: Array<[unknown, string]> = [
    [null, "expected an object, got null"],
    [{ name: "1abc", query, callback }, 'system name "1abc" must match'],
    [{ name: "s", query: {}, callback }, "query must be a Query, got an object"],
    [{ name: "s", query }, "callback must be a function, got undefined"],
    [{ name: "s", query, callback, destroy: 1 }, "destroy must be a function, got 1"],
    [{ name: "s", query, callback, init: "x" }, 'init must be a function, got "x"'],
    [{ name: "s", query, callback, argCount: 5 }, "argCount must be an integer from 0 to 4, got 5"],
  ];
  for (const [spec, reason] of cases) {
    assertThrows(() => new System(spec as never), SpecError, `Invalid system specification: ${reason}`);
  }
});
