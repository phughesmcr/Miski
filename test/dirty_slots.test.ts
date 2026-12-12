/// <reference lib="deno.ns" />

import { Component, entityIndex, SpecError, World, WorldStateError } from "../mod.ts";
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
});
