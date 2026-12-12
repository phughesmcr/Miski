/// <reference lib="deno.ns" />

import { ArgumentError, Component, entityIndex, field, Query, SnapshotRing, SpecError, World } from "../mod.ts";
import { assert, assertEquals, assertThrows, ids } from "./helpers.ts";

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
  const loose = new Int32Array(4);
  loose[1] = 9;
  const bufferRing = new SnapshotRing([], 1, [loose]);
  bufferRing.capture();
  loose[1] = 0;
  loose[2] = 4;
  bufferRing.restore();
  assertEquals(loose[1], 9, "a caller-supplied buffer is restored");
  assertEquals(loose[2], 0, "the other changed cell is restored");
  assertThrows(() => new SnapshotRing([label], 2), SpecError, "string or object");
  assert(world.components.isRegistered(Health), "rejection does not unregister the component");
});

Deno.test("restore bumps the revision and marks restored owners changed", async () => {
  const world = new World({ capacity: 16, components: [Position, Health] });
  await world.init();
  const moved = world.entities.createOrThrow();
  const still = world.entities.createOrThrow();
  world.components.add(Position, moved, { x: 1, y: 2 });
  world.components.add(Position, still, { x: 5, y: 5 });
  world.components.add(Health, moved, { hp: 7 });
  const position = world.components.getInstanceOrThrow(Position);
  const health = world.components.getInstanceOrThrow(Health);
  const positionQuery = new Query({ all: [Position] });
  const healthQuery = new Query({ all: [Health] });
  const ring = new SnapshotRing([position, health], 2);
  world.refresh();
  ring.capture();

  // An unchanged restore leaves revisions and the changed window alone.
  const quietRevision = world.queryRevision(positionQuery);
  const quietInstanceRevision = position.revision;
  ring.restore();
  assertEquals(world.queryRevision(positionQuery), quietRevision, "an unchanged restore keeps the query revision");
  assertEquals(position.revision, quietInstanceRevision, "an unchanged restore keeps the instance revision");
  assertEquals(ids(world.components.getChanged(Position)), [], "an unchanged restore marks nothing");

  const slot = entityIndex(moved);
  position.storage.partitions.x[slot] = 9;
  world.refresh();
  const before = world.queryRevision(positionQuery);
  const healthBefore = world.queryRevision(healthQuery);
  ring.restore();
  assertEquals(position.storage.partitions.x[slot], 1, "x restored");
  assert(world.queryRevision(positionQuery) > before, "restore moves the query revision");
  assert(position.revision > quietInstanceRevision, "restore bumps the instance revision");
  assertEquals(ids(world.components.getChanged(Position)), [moved], "only the restored owner is changed");
  assertEquals(world.queryRevision(healthQuery), healthBefore, "a component whose cells match is untouched");
  assertEquals(ids(world.components.getChanged(Health)), [], "a matching component marks nothing");
});

Deno.test("restoring a non-owner cell bumps the revision without marking it changed", async () => {
  const world = new World({ capacity: 16, components: [Health] });
  await world.init();
  const health = world.components.getInstanceOrThrow(Health);
  const query = new Query({ all: [Health] });
  const ring = new SnapshotRing([health], 1);
  ring.capture();
  health.storage.partitions.hp[3] = 4;
  const before = world.queryRevision(query);
  ring.restore();
  assertEquals(health.storage.partitions.hp[3], 0, "the stray cell is restored");
  assert(world.queryRevision(query) > before, "the component revision moves");
  assertEquals(ids(world.components.getChanged(Health)), [], "a non-owner is never reported changed");
});
