/// <reference lib="deno.ns" />

import {
  ArgumentError,
  collectDirtyCells,
  Component,
  entityIndex,
  field,
  loadWorld,
  saveWorld,
  SnapshotRing,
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

const Ammo = new Component({ name: "dirtyAmmo", schema: { count: Int32Array }, maxOwners: 4 });
const Label = new Component({ name: "dirtyLabel", schema: { text: field.string() } });
const Marker = new Component({ name: "dirtyMarker" });

async function rollbackWorld(): Promise<World> {
  const world = new World({ capacity: 16, components: [Position, Ammo, Label, Marker], dirtySlots: true });
  await world.init();
  return world;
}

/** The sticky bit and the changed window must agree with `expected` for one component. */
function assertMarked(world: World, component: string, expected: Entity[], message: string): void {
  assertEquals(Array.from(world.components.getDirty(component)), expected, `${message}: dirty`);
  assertEquals(Array.from(world.components.getChanged(component)), expected, `${message}: changed`);
}

Deno.test("rollback marks restored capped cells and string fields dirty and changed", async () => {
  const world = await rollbackWorld();
  const written = world.entities.createOrThrow();
  const untouched = world.entities.createOrThrow();
  for (const entity of [written, untouched]) {
    world.components.add(Ammo, entity, { count: 100 });
    world.components.add(Label, entity, { text: "a" });
  }
  world.refresh();
  world.components.clearDirty(Ammo);
  world.components.clearDirty(Label);

  const scope = new WorldRollbackScope(world);
  world.components.setData(Ammo, written, { count: 0 });
  world.components.setData(Label, written, { text: "b" });
  world.components.clearDirty(Ammo);
  world.components.clearDirty(Label);
  world.refresh();
  scope.restore();

  assertEquals(world.components.getDataOrThrow(Ammo, written).count, 100, "the capped value is back");
  assertEquals(world.components.getDataOrThrow(Label, written).text, "a", "the string is back");
  assertMarked(world, Ammo.name, [written], "capped");
  assertMarked(world, Label.name, [written], "string");
});

Deno.test("rollback marks a component it gives back", async () => {
  const world = await rollbackWorld();
  const entity = world.entities.createOrThrow();
  world.components.add(Ammo, entity);
  world.components.add(Label, entity);
  world.components.add(Marker, entity);
  world.refresh();
  world.components.clearDirty(Ammo);
  world.components.clearDirty(Label);

  const scope = new WorldRollbackScope(world);
  world.entities.destroy(entity);
  scope.restore();

  assertMarked(world, Ammo.name, [entity], "capped");
  assertMarked(world, Label.name, [entity], "string");
  assertEquals(Array.from(world.components.getDirty(Marker)), [], "tags are never dirty");
});

Deno.test("rolling back an add leaves no dirty bit on the slot", async () => {
  const world = await rollbackWorld();
  const entity = world.entities.createOrThrow();
  const scope = new WorldRollbackScope(world);
  world.components.add(Position, entity, { x: 1, y: 1 });
  world.components.add(Ammo, entity, { count: 1 });
  scope.restore();

  assertEquals(Array.from(world.components.getDirty(Position)), [], "no dense non-owner is listed");
  assertEquals(Array.from(world.components.getDirty(Ammo)), [], "no capped non-owner is listed");
});

Deno.test("an unchanged rollback keeps the captured changed window and marks nothing", async () => {
  const world = await rollbackWorld();
  const first = world.entities.createOrThrow();
  const second = world.entities.createOrThrow();
  world.components.add(Ammo, first, { count: 1 });
  world.components.add(Ammo, second, { count: 2 });
  world.refresh();
  world.components.clearDirty(Ammo);
  world.components.setData(Ammo, second, { count: 3 });
  world.components.clearDirty(Ammo);

  new WorldRollbackScope(world).restore();

  assertEquals(Array.from(world.components.getChanged(Ammo)), [second], "only the captured member");
  assertEquals(Array.from(world.components.getDirty(Ammo)), [], "nothing was restored over");
});

Deno.test("loading a save marks differing cells dirty and leaves the saved changed window", async () => {
  const world = await rollbackWorld();
  const entity = world.entities.createOrThrow();
  world.components.add(Ammo, entity, { count: 7 });
  world.refresh();
  const save = saveWorld(world);
  world.components.setData(Ammo, entity, { count: 8 });
  world.components.clearDirty(Ammo);

  loadWorld(world, save);

  assertEquals(Array.from(world.components.getDirty(Ammo)), [entity], "the loaded cell differs");
  assertEquals(Array.from(world.components.getChanged(Ammo)), [], "the save had an empty window");
});

Deno.test("a snapshot ring restore marks the slots it rewrites dirty", async () => {
  const world = await rollbackWorld();
  const entity = world.entities.createOrThrow();
  world.components.add(Position, entity, { x: 1, y: 1 });
  const ring = new SnapshotRing([world.components.getInstanceOrThrow(Position)], 1);
  ring.capture();
  world.components.setData(Position, entity, { x: 2 });
  world.components.clearDirty(Position);

  ring.restore(1);

  assert(world.components.isDirty(Position, entity), "the restored slot is sticky-dirty");
});

Deno.test("collectDirtyCells compares the bits of float views", () => {
  const words = new ArrayBuffer(32);
  const sent = new ArrayBuffer(32);
  const out = new Uint32Array(4);
  // -1 and -2 are both NaN as floats.
  new Int32Array(words)[1] = -1;
  new Int32Array(sent)[1] = -2;
  for (const View of [Float32Array, Float64Array]) {
    const current = new View(words);
    const shadow = new View(sent);
    const stride = current.length / 4;
    assertEquals(collectDirtyCells(current, shadow, stride, 4, out), 1, `${View.name} sees the difference`);
    assertEquals(out[0], 0, `${View.name} reports the slot`);
    new Int32Array(words).set(new Int32Array(sent));
    assertEquals(collectDirtyCells(current, shadow, stride, 4, out), 0, `${View.name} matches equal bits`);
    new Int32Array(words)[1] = -1;
  }
});

Deno.test("a no-op rollback or load marks nothing when object fields have equals", async () => {
  type Box = { v: number };
  const boxed = new Component({
    name: "equalBox",
    schema: {
      n: Float32Array,
      box: field.object<Box>({
        create: () => ({ v: 1 }),
        clone: (box) => ({ ...box }),
        equals: (a, b) => a.v === b.v,
        encode: (box) => box.v,
        decode: (v) => ({ v: Number(v) }),
      }),
    },
  });
  const world = new World({ capacity: 16, components: [boxed], dirtySlots: true });
  await world.init();
  const instance = world.components.getInstanceOrThrow(boxed);
  const first = world.entities.createOrThrow();
  const second = world.entities.createOrThrow();
  world.components.add(boxed, first, { n: 1 });
  world.components.add(boxed, second, { n: 2 });
  world.refresh();
  instance.clearDirty(first);
  instance.clearDirty(second);
  const marks = () => [
    Array.from(world.components.getChanged(boxed)).length,
    Array.from(world.components.getDirty(boxed)).length,
  ];
  assertEquals(marks(), [0, 0], "the starting point is clean");

  const save = saveWorld(world);
  new WorldRollbackScope(world).restore();
  assertEquals(marks(), [0, 0], "a rollback that changed nothing marks nothing");
  loadWorld(world, save);
  assertEquals(Array.from(world.components.getDirty(boxed)), [], "nor does loading the same state");

  const scope = new WorldRollbackScope(world);
  (world.components.getDataOrThrow(boxed, second) as { box: Box }).box.v = 9;
  scope.restore();
  assertEquals(Array.from(world.components.getDirty(boxed)), [second], "a change inside the object is marked");
});

Deno.test("an object field without equals, or with a throwing one, counts as rewritten", async () => {
  const cloned = new Component({
    name: "noEquals",
    schema: { box: field.object<{ v: number }>({ create: () => ({ v: 1 }), clone: (box) => ({ ...box }) }) },
  });
  const throwing = new Component({
    name: "throwingEquals",
    schema: {
      box: field.object<{ v: number }>({
        create: () => ({ v: 1 }),
        clone: (box) => ({ ...box }),
        equals: () => {
          throw new Error("equals");
        },
      }),
    },
  });
  const world = new World({ capacity: 16, components: [cloned, throwing], dirtySlots: true });
  await world.init();
  const entity = world.entities.createOrThrow();
  world.components.add(cloned, entity);
  world.components.add(throwing, entity);
  world.refresh();
  world.components.getInstanceOrThrow(cloned).clearDirty(entity);
  world.components.getInstanceOrThrow(throwing).clearDirty(entity);
  new WorldRollbackScope(world).restore();
  assertEquals(Array.from(world.components.getDirty(cloned)), [entity], "a clone is another reference");
  assertEquals(Array.from(world.components.getDirty(throwing)), [entity], "the throw does not abort the restore");
  assert(world.entities.isActive(entity), "the world is whole");
});

Deno.test("collectDirty tells two NaN payloads apart", async () => {
  const floats = new Component({ name: "nanColumns", schema: { f: Float32Array, d: Float64Array } });
  const world = new World({ capacity: 8, components: [floats] });
  await world.init();
  const entity = world.entities.createOrThrow();
  world.components.add(floats, entity, {});
  const { f, d } = world.components.getInstanceOrThrow(floats).storage!.partitions;
  const fBits = new Int32Array(f.buffer, f.byteOffset, f.length);
  const dBits = new Int32Array(d.buffer, d.byteOffset, d.length * 2);
  const slot = entityIndex(entity);
  fBits[slot] = -1;
  dBits[slot * 2] = -1;
  dBits[slot * 2 + 1] = -1;
  const shadow = [new Float32Array(f.length), new Float64Array(d.length)] as const;
  new Int32Array(shadow[0].buffer).set(fBits);
  new Int32Array(shadow[1].buffer).set(dBits);
  const out = new Uint32Array(8);
  assertEquals(world.components.collectDirty(floats, shadow, out), 0, "a copied shadow matches");
  fBits[slot] = -2;
  assertEquals(world.components.collectDirty(floats, shadow, out), 1, "a new Float32 payload is a change");
  fBits[slot] = -1;
  dBits[slot * 2] = -2;
  assertEquals(world.components.collectDirty(floats, shadow, out), 1, "a new Float64 payload is a change");
});
