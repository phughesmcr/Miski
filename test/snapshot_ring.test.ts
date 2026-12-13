/// <reference lib="deno.ns" />

import {
  ArgumentError,
  asSlotIndex,
  Component,
  entityIndex,
  field,
  loadWorld,
  Query,
  saveWorld,
  SnapshotRing,
  SpecError,
  World,
  WorldRollbackScope,
  WorldStateError,
} from "../mod.ts";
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
  const rows = { data: new Int32Array(8), stride: 2, entities: world.entities };
  assertThrows(() => new SnapshotRing([], 1, [{ ...rows, data: new BigInt64Array(2) as never }]), SpecError, "numeric");
  assertThrows(() => new SnapshotRing([], 1, [{ ...rows, stride: 0 }]), SpecError, "stride");
  assertThrows(() => new SnapshotRing([], 1, [{ ...rows, entities: {} as never }]), SpecError, "entities");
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
  const bystander = world.entities.createOrThrow();
  const slot = entityIndex(bystander);
  const health = world.components.getInstanceOrThrow(Health);
  const query = new Query({ all: [Health] });
  const ring = new SnapshotRing([health], 1);
  ring.capture();
  health.storage.partitions.hp[slot] = 4;
  const before = world.queryRevision(query);
  ring.restore();
  assertEquals(health.storage.partitions.hp[slot], 0, "the stray cell is restored");
  assert(world.queryRevision(query) > before, "the component revision moves");
  assertEquals(ids(world.components.getChanged(Health)), [], "a non-owner is never reported changed");
});

Deno.test("restore stops at the highest high-water mark the world has had", async () => {
  const world = new World({ capacity: 16, components: [Health] });
  await world.init();
  const health = world.components.getInstanceOrThrow(Health);
  const column = health.storage.partitions.hp;
  const ring = new SnapshotRing([health], 1);
  ring.capture();
  world.entities.createAt(asSlotIndex(2));
  column[2] = 1;
  column[3] = 1;
  ring.restore();
  assertEquals(column[2], 0, "a slot issued since the capture is restored");
  assertEquals(column[3], 1, "a slot no entity ever held is not walked");

  const scope = new WorldRollbackScope(world);
  const top = world.entities.createAt(asSlotIndex(9));
  world.components.add(Health, top, { hp: 5 });
  ring.capture();
  scope.restore();
  assert(world.entities.highWater <= 9, "rollback lowered the mark");
  column[9] = 8;
  ring.restore();
  assertEquals(column[9], 5, "the peak still covers the slot");
});

Deno.test("restore compares and copies bits across every column width", async () => {
  const Wide = new Component({
    name: "ringWide",
    schema: {
      f: Float32Array,
      d: Float64Array,
      u8: Uint8Array,
      i16: Int16Array,
    },
  });
  // A capacity that is not a multiple of 4 leaves a tail past the last whole word.
  const world = new World({ capacity: 19, components: [Wide] });
  await world.init();
  for (let slot = 0; slot < 19; slot++) world.components.add(Wide, world.entities.createOrThrow(), {});
  world.refresh();
  const wide = world.components.getInstanceOrThrow(Wide);
  const { f, d, u8, i16 } = wide.storage!.partitions;
  const bits = new Int32Array(f.buffer, f.byteOffset, f.length);
  bits[1] = -1; // two NaN payloads under the float view
  bits[2] = -2;
  d[3] = -0;
  const ring = new SnapshotRing([wide], 1);
  ring.capture();

  bits[1] = -2;
  bits[2] = -1;
  d[3] = 0;
  d[4] = 5;
  u8[18] = 6;
  i16[17] = 7;
  const revision = wide.revision;
  ring.restore();
  assertEquals([bits[1], bits[2]], [-1, -2], "NaN payloads are restored bit for bit");
  assert(Object.is(d[3], -0), "-0 is restored over 0");
  assertEquals([d[4], u8[18], i16[17]], [0, 0, 0], "wide, byte and halfword cells are restored");
  assertEquals(wide.revision, revision + 1, "one revision per restore");
  const changed = Array.from(world.components.getChanged(Wide), entityIndex).sort((a, b) => a - b);
  assertEquals(changed, [1, 2, 3, 4, 17, 18], "each differing slot is marked");

  ring.restore();
  assertEquals(wide.revision, revision + 1, "a second restore finds nothing to write");
});

Deno.test("SnapshotRing restore throws inside the reuse veto and writes nothing", async () => {
  const world = new World({ capacity: 16, components: [Health] });
  await world.init();
  const health = world.components.getInstanceOrThrow(Health);
  const column = health.storage.partitions.hp;
  const ring = new SnapshotRing([health], 1);
  world.entities.createAt(asSlotIndex(0));
  ring.capture();
  column[0] = 3;
  world.entities.setReuseVeto(() => {
    ring.restore();
    return false;
  });
  assertThrows(() => world.entities.create(), WorldStateError, "reuse veto");
  assertEquals(column[0], 3, "nothing was written");
});

Deno.test("a slot buffer is restored per row up to the high-water mark", async () => {
  const world = new World({ capacity: 8, components: [Health] });
  await world.init();
  world.entities.createOrThrow();
  const data = new Float32Array(8 * 3);
  const bits = new Int32Array(data.buffer);
  const ring = new SnapshotRing([], 1, [{ data, stride: 3, entities: world.entities }]);
  bits[2] = -1; // two NaN payloads under the float view
  ring.capture();
  bits[2] = -2;
  data[3 * 4] = 5; // slot 4: no entity held it at capture or at restore
  ring.restore();
  assertEquals(bits[2], -1, "the captured bits are back");
  assertEquals(data[3 * 4], 5, "a row above the high-water mark is not touched");

  world.entities.createAt(asSlotIndex(4));
  ring.restore();
  assertEquals(data[3 * 4], 0, "a row below the current mark is restored");
});

Deno.test("restore reverts a slot that a rollback or a load dropped below the mark since the capture", async () => {
  const world = new World({ capacity: 16, components: [Health] });
  await world.init();
  const health = world.components.getInstanceOrThrow(Health);
  const column = health.storage.partitions.hp;
  const rows = new Int32Array(16 * 2);
  const ring = new SnapshotRing([health], 1, [{ data: rows, stride: 2, entities: world.entities }]);
  const save = saveWorld(world);
  ring.capture();

  const write = () => {
    world.components.add(Health, world.entities.createAt(asSlotIndex(7)), { hp: 55 });
    rows[7 * 2] = 55;
  };
  const scope = new WorldRollbackScope(world);
  write();
  scope.restore();
  assert(world.entities.highWater <= 7, "the rollback lowered the mark below the slot");
  ring.restore();
  assertEquals(column[7], 0, "the component cell is reverted");
  assertEquals(rows[7 * 2], 0, "so is the buffer row");

  write();
  loadWorld(world, save);
  assert(world.entities.highWater <= 7, "the load lowered it too");
  ring.restore();
  assertEquals(column[7], 0, "the component cell is reverted after a load");
  assertEquals(rows[7 * 2], 0, "so is the buffer row after a load");
});
