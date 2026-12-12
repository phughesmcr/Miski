/// <reference lib="deno.ns" />

import {
  AlreadyRegisteredError,
  Component,
  type DynamicComponent,
  type DynamicComponentInstance,
  entityIndex,
  loadWorld,
  Prefab,
  Query,
  saveWorld,
  SpecError,
  World,
  WorldStateError,
} from "../mod.ts";
import { assert, assertEquals, assertStrictEquals, assertThrows } from "./helpers.ts";

const Anchor = new Component({ name: "runtimeAnchor", schema: { x: Float32Array } });

function column(instance: DynamicComponentInstance, key: string): ArrayLike<number> {
  assert(instance.storage !== null, "defined component has storage");
  const partitions = instance.storage.partitions as Record<string, ArrayLike<number>>;
  const view = partitions[key];
  assert(view !== undefined, `missing column ${key}`);
  return view;
}

function own(
  world: World,
  component: DynamicComponent,
  entity: ReturnType<World["entities"]["createOrThrow"]>,
  data?: Record<string, number>,
): void {
  world.components.add(component as never, entity, data as never);
}

Deno.test("define registers a load-time schema on a live world", async () => {
  const world = new World({ capacity: 16, components: [Anchor] });
  await world.init();
  const entity = world.entities.createOrThrow();
  own(world, Anchor, entity, { x: 1 });
  const anchor = world.components.getInstanceOrThrow(Anchor);
  const anchorColumn = anchor.storage.partitions.x;

  const health = world.components.define({ name: "runtimeHealth", schema: { hp: Int32Array } });
  const tag = world.components.define({ name: "runtimeTag" });
  assertStrictEquals(world.components.count, 3, "count includes components defined after construction");
  assert(world.components.isRegistered(health), "defined component is registered");
  assert(world.components.isRegistered("runtimeTag"), "defined tag is registered by name");
  assertStrictEquals(
    world.components.getInstanceOrThrow(Anchor).storage.partitions.x,
    anchorColumn,
    "existing column view stays put",
  );

  own(world, health, entity, { hp: 9 });
  own(world, tag, entity);
  const healthInstance = world.components.getInstanceOrThrow(health);
  assertEquals(column(healthInstance, "hp")[entityIndex(entity)], 9, "defined column stores the write");
  assert(world.components.has(tag, entity), "entity owns the defined tag");
  assertEquals(
    Array.from(world.entities.query(new Query({ all: [health, tag] }))),
    [entity],
    "a query registered after define matches the new components",
  );

  const spawned = world.entities.instantiateOrThrow(new Prefab({ components: [[health, { hp: 4 }]] }));
  assertEquals(column(healthInstance, "hp")[entityIndex(spawned)], 4, "a prefab can spawn a defined component");
  anchorColumn[entityIndex(entity)] = 3;
  assertEquals(world.components.getDataOrThrow(Anchor, entity).x, 3, "the original column still accepts writes");
});

Deno.test("define before init is visible to create and query", async () => {
  const world = new World({ capacity: 16, components: [Anchor] });
  const health = world.components.define({ name: "runtimeEarlyHealth", schema: { hp: Int32Array } });
  await world.init();
  const entity = world.entities.createOrThrow([[health, { hp: 2 }]] as never);
  assertEquals(
    column(world.components.getInstanceOrThrow(health), "hp")[entityIndex(entity)],
    2,
    "create bundle accepts a component defined before init",
  );
});

Deno.test("define rejects a malformed schema and a duplicate name", async () => {
  const world = new World({ capacity: 16, components: [Anchor] });
  assertThrows(
    () => world.components.define({ name: "runtimeBad", schema: { hp: "nope" } }),
    SpecError,
    "Invalid component specification",
  );
  assertThrows(
    () => world.components.define({ name: "runtimeEmpty", schema: {} }),
    SpecError,
    "at least one",
  );
  assertThrows(
    () => world.components.define({ name: "1runtime" }),
    SpecError,
    "1runtime",
  );
  assertStrictEquals(world.components.count, 1, "a rejected spec is not registered");
  world.components.define({ name: "runtimeOnce" });
  assertThrows(
    () => world.components.define({ name: "runtimeOnce" }),
    AlreadyRegisteredError,
    "already registered",
  );
  await world.init();
});

Deno.test("define is refused once a query is registered", async () => {
  const world = new World({ capacity: 16, components: [Anchor] });
  await world.init();
  Array.from(world.entities.query(new Query({ all: [Anchor] })));
  const before = world.components.count;
  assertThrows(
    () => world.components.define({ name: "runtimeLate" }),
    WorldStateError,
    "before registering queries",
  );
  assertStrictEquals(world.components.count, before, "a refused define leaves the registry unchanged");
  assert(world.components.isRegistered("runtimeLate") === false, "the refused name is not registered");
});

Deno.test("define widens archetype bitfields past one word", async () => {
  const world = new World({ capacity: 16, components: [Anchor] });
  await world.init();
  const entity = world.entities.createOrThrow();
  own(world, Anchor, entity, { x: 1 });
  let last: DynamicComponent = Anchor;
  for (let i = 0; i < 40; i++) {
    last = world.components.define({ name: `runtimeWide${i}`, schema: { n: Int32Array } });
  }
  own(world, last, entity, { n: 7 });
  assertEquals(
    Array.from(world.entities.query(new Query({ all: [Anchor, last] }))).length,
    1,
    "a query matches across a bitfield wider than 32 components",
  );
  assertEquals(
    column(world.components.getInstanceOrThrow(last), "n")[entityIndex(entity)],
    7,
    "the component past the first bitfield word stores its value",
  );
});

Deno.test("a save round-trips a component defined after construction", async () => {
  const world = new World({ capacity: 16, components: [Anchor] });
  const health = world.components.define({ name: "runtimeSavedHealth", schema: { hp: Int32Array } });
  await world.init();
  const entity = world.entities.createOrThrow();
  own(world, health, entity, { hp: 6 });
  const bytes = saveWorld(world);

  const restored = new World({ capacity: 16, components: [Anchor] });
  const restoredHealth = restored.components.define({
    name: "runtimeSavedHealth",
    schema: { hp: Int32Array },
  });
  await restored.init();
  loadWorld(restored, bytes);
  const loaded = restored.entities.getActive();
  let found = false;
  for (const candidate of loaded) {
    if (!restored.components.has(restoredHealth, candidate)) continue;
    found = true;
    assertEquals(
      column(restored.components.getInstanceOrThrow(restoredHealth), "hp")[entityIndex(candidate)],
      6,
      "loaded hp",
    );
  }
  assert(found, "the loaded entity owns the defined component");
});

Deno.test("define rejects a destroyed world", async () => {
  const world = new World({ capacity: 16, components: [Anchor] });
  await world.init();
  await world.destroy();
  assertThrows(
    () => world.components.define({ name: "runtimeDestroyed" }),
    WorldStateError,
    "already been destroyed",
  );
});
