/// <reference lib="deno.ns" />

import { ArgumentError, Component, entityIndex, field, SnapshotRing, SpecError, World } from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./helpers.ts";

const Position = new Component({ name: "ringPosition", schema: { x: Float32Array, y: Float32Array } });
const Health = new Component({ name: "ringHealth", schema: { hp: Int32Array } });
const Label = new Component({ name: "ringLabel", schema: { text: field.string() } });

Deno.test("capture and restore copy a component subset in place", async () => {
  const world = new World({ capacity: 16, components: [Position, Health] });
  await world.init();
  const entity = world.entities.createOrThrow();
  world.components.add(Position, entity, { x: 1, y: 2 });
  world.components.add(Health, entity, { hp: 7 });
  const position = world.components.getInstanceOrThrow(Position);
  const health = world.components.getInstanceOrThrow(Health);
  const slot = entityIndex(entity);
  const ring = new SnapshotRing([position], 3);
  ring.capture();

  position.storage.partitions.x[slot] = 9;
  position.storage.partitions.y[slot] = 8;
  health.storage.partitions.hp[slot] = 3;
  ring.restore();
  assertEquals(position.storage.partitions.x[slot], 1, "x restored");
  assertEquals(position.storage.partitions.y[slot], 2, "y restored");
  assertEquals(health.storage.partitions.hp[slot], 3, "a component outside the ring is left alone");
});

Deno.test("the ring overwrites the oldest capture", async () => {
  const world = new World({ capacity: 16, components: [Health] });
  await world.init();
  const entity = world.entities.createOrThrow();
  world.components.add(Health, entity, { hp: 0 });
  const health = world.components.getInstanceOrThrow(Health);
  const column = health.storage.partitions.hp;
  const slot = entityIndex(entity);
  const ring = new SnapshotRing([health], 2);

  column[slot] = 1;
  ring.capture();
  column[slot] = 2;
  ring.capture();
  column[slot] = 3;
  ring.capture();
  assertEquals(ring.count, 2, "the ring stays at its depth");

  ring.restore(1);
  assertEquals(column[slot], 3, "age 1 is the newest capture");
  ring.restore(2);
  assertEquals(column[slot], 2, "age 2 is the capture before the wrap");
  assertThrows(() => ring.restore(3), ArgumentError, "from 1 to 2");
});

Deno.test("SnapshotRing rejects a bad depth and a non-numeric column", async () => {
  const world = new World({ capacity: 16, components: [Health, Label] });
  await world.init();
  const health = world.components.getInstanceOrThrow(Health);
  const label = world.components.getInstanceOrThrow(Label);
  assertThrows(() => new SnapshotRing([health], 0), SpecError, "positive integer");
  assertThrows(() => new SnapshotRing([], 1), SpecError, "at least one");
  assertThrows(() => new SnapshotRing([label], 2), SpecError, "string or object");
  assert(world.components.isRegistered(Health), "rejection does not unregister the component");
});
