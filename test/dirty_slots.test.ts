/// <reference lib="deno.ns" />

import {
  ArgumentError,
  collectDirtyCells,
  Component,
  entityIndex,
  SpecError,
  World,
  WorldRollbackScope,
  WorldStateError,
} from "../mod.ts";
import type { Entity } from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./helpers.ts";

const Position = new Component({ name: "dirtyPosition", schema: { x: Float32Array, y: Float32Array } });

Deno.test("API writes set a sticky dirty bit and a raw column store does not", async () => {
  const world = new World({ capacity: 16, components: [Position], dirtySlots: true });
  await world.init();
  const entity = world.entities.createOrThrow();
  const other = world.entities.createOrThrow();
  world.components.add(Position, entity, { x: 1, y: 2 });
  world.components.add(Position, other);
  world.components.clearDirty(Position);

  assert(world.components.isDirty(Position, entity) === false, "cleared slot is clean");
  assert(world.components.isDirty(Position, other) === false, "untouched slot is clean");

  const instance = world.components.getInstanceOrThrow(Position);
  instance.storage.partitions.x[entityIndex(entity)] = 9;
  assert(instance.isDirty(entity) === false, "a direct typed-array store is not dirty");
  assertEquals(instance.storage.partitions.x[entityIndex(entity)], 9, "the raw store still landed");

  const columns = instance.storage.partitions;
  const shadow = [new Float32Array(columns.x), new Float32Array(columns.y)];
  const out = new Uint32Array(8);
  assertEquals(world.components.collectDirty(Position, shadow, out), 0, "a shadow copied after the store matches");
  columns.x[entityIndex(entity)] = 11;
  assertEquals(world.components.collectDirty(Position, shadow, out), 1, "collectDirty sees the raw store");
  assertEquals(out[0], entity, "collectDirty writes the owner");
  assert(instance.isDirty(entity) === false, "the raw store still does not set the sticky bit");

  instance.set(entity, "x", 4);
  assert(world.components.isDirty(Position, entity), "instance.set sets the bit");
  assert(world.components.isDirty(Position, other) === false, "the other slot stays clean");
  assertEquals(Array.from(world.components.getDirty(Position)), [entity], "getDirty lists the written entity");

  world.components.clearDirty(Position, entity);
  assert(instance.isDirty(entity) === false, "clearDirty drops one entity");

  world.components.setData(Position, entity, { y: 5 });
  instance.proxy.entity = other;
  instance.proxy.x = 8;
  assert(instance.isDirty(entity), "setData sets the bit");
  assert(instance.isDirty(other), "a proxy write sets the bit");
  world.components.clearDirty(Position, entity);
  assert(instance.isDirty(other), "clearing one entity leaves the other");

  world.refresh();
  assert(instance.isDirty(other), "refresh does not clear dirty bits");
  assertEquals(Array.from(world.components.getChanged(Position)), [], "refresh still clears the changed window");

  world.components.remove(Position, other);
  assertEquals(Array.from(world.components.getDirty(Position)), [], "removing the owner drops its dirty bit");
});

Deno.test("dirty slots stay off unless the world asks for them", async () => {
  assertThrows(
    () => new World({ capacity: 16, components: [Position], dirtySlots: "yes" as never }),
    SpecError,
    "dirtySlots must be a boolean",
  );
  const world = new World({ capacity: 16, components: [Position] });
  await world.init();
  const entity = world.entities.createOrThrow();
  world.components.add(Position, entity);
  assertThrows(() => world.components.isDirty(Position, entity), WorldStateError, "dirtySlots: true");
  assertThrows(() => world.components.getDirty(Position), WorldStateError, "dirtySlots: true");
  assertThrows(() => world.components.clearDirty(Position), WorldStateError, "dirtySlots: true");

  const columns = world.components.getInstanceOrThrow(Position).storage.partitions;
  columns.x[entityIndex(entity)] = 4;
  const shadow = [new Float32Array(columns.x.length), new Float32Array(columns.y.length)];
  const out = new Uint32Array(4);
  assertEquals(world.components.collectDirty(Position, shadow, out), 1, "shadow compare does not need the sticky bits");
  assertEquals(out[0], entity, "the raw owner is the dirty slot");
});

Deno.test("getDirty and collectDirty list owners in slot order", async () => {
  const world = new World({ capacity: 16, components: [Position], dirtySlots: true });
  await world.init();
  const entities: Entity[] = [];
  for (let i = 0; i < 8; i++) entities.push(world.entities.createOrThrow());
  for (const entity of entities) world.components.add(Position, entity);
  world.components.clearDirty(Position);
  const instance = world.components.getInstanceOrThrow(Position);
  for (let i = entities.length - 1; i >= 0; i--) instance.set(entities[i]!, "x", i + 1);
  assertEquals(Array.from(world.components.getDirty(Position)), entities, "sticky bits yield slot order");

  const columns = instance.storage.partitions;
  const shadow = [new Float32Array(columns.x.length), new Float32Array(columns.y.length)];
  const out = new Uint32Array(8);
  assertEquals(
    world.components.collectDirty(Position, shadow, out),
    8,
    "every written owner differs from the zero shadow",
  );
  assertEquals(Array.from(out), entities, "shadow compare yields slot order");
});

Deno.test("rollback of a sent value is dirty, and the shadow still holds the sent cells", async () => {
  const world = new World({ capacity: 16, components: [Position], dirtySlots: true });
  await world.init();
  const entity = world.entities.createOrThrow();
  world.components.add(Position, entity, { x: 0, y: 0 });
  world.components.clearDirty(Position);
  const instance = world.components.getInstanceOrThrow(Position);
  const columns = instance.storage.partitions;
  const shadow = [new Float32Array(columns.x.length), new Float32Array(columns.y.length)];
  const out = new Uint32Array(4);

  const scope = new WorldRollbackScope(world);
  instance.set(entity, "x", 100);
  world.components.clearDirty(Position);
  shadow[0]!.set(columns.x);
  shadow[1]!.set(columns.y);
  assert(world.components.isDirty(Position, entity) === false, "the sent value is clean");
  assertEquals(world.components.collectDirty(Position, shadow, out), 0, "the shadow matches the sent value");
  scope.restore();

  assertEquals(columns.x[entityIndex(entity)], 0, "rollback restored 0");
  assert(world.components.isDirty(Position, entity), "the restored cell is sticky-dirty");
  assertEquals(Array.from(world.components.getDirty(Position)), [entity], "getDirty lists the restored owner");
  assertEquals(world.components.collectDirty(Position, shadow, out), 1, "the shadow still holds 100");
  assertEquals(out[0], entity, "collectDirty writes the restored owner");
});

Deno.test("dirty reads and clears throw before the world is initialized", () => {
  const world = new World({ capacity: 16, components: [Position], dirtySlots: true });
  const entity = 0 as Entity;
  assertThrows(() => world.components.isDirty(Position, entity), WorldStateError, "World has not been initialized");
  assertThrows(() => world.components.getDirty(Position), WorldStateError, "World has not been initialized");
  assertThrows(() => world.components.clearDirty(Position), WorldStateError, "World has not been initialized");
  assertThrows(
    () => world.components.collectDirty(Position, [], new Uint32Array(1)),
    WorldStateError,
    "World has not been initialized",
  );
});

Deno.test("collectDirtyCells reports a raw word store in slot order", () => {
  const words = 4;
  const slotCount = 3;
  const current = new Int32Array(slotCount * words);
  const shadow = new Int32Array(current.length);
  const out = new Uint32Array(slotCount);
  current[2 * words + 1] = 5;
  current[0 * words + 3] = 1;
  assertEquals(collectDirtyCells(current, shadow, words, slotCount, out), 2, "two word rows differ");
  assertEquals(out[0], 0, "the lower slot is first");
  assertEquals(out[1], 2, "the higher slot is second");
  assertThrows(
    () => collectDirtyCells(current, shadow, words, slotCount, new Uint32Array(1)),
    ArgumentError,
    "out length",
  );
});
