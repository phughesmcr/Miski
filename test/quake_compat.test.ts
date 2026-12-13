/// <reference lib="deno.ns" />

import { SharedPartitionedBuffer } from "@phughesmcr/partitionedbuffer";
import {
  ArgumentError,
  asSlotIndex,
  Component,
  entityIndex,
  loadWorld,
  saveWorld,
  SnapshotRing,
  SpecError,
  World,
  WorldRollbackScope,
  WorldSaveError,
  WorldStateError,
} from "../mod.ts";
import { createWordBlock } from "../src/quake-compat/mod.ts";
import { assert, assertEquals, assertThrows } from "./helpers.ts";

const Marker = new Component({ name: "wordMarker", schema: { n: Int32Array } });

function makeWorld(shared = false): World {
  return new World({
    capacity: 8,
    components: [Marker],
    ...(shared ? { sharedStorage: true } : {}),
  });
}

Deno.test("createWordBlock is row-major and the int and float views alias", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 8, vec3Fields: [1, 5] });
  const entity = world.entities.createAt(asSlotIndex(2));
  const slot = entityIndex(entity);
  const at = block.index(slot, 3);
  assertEquals(at, slot * 8 + 3, "index is slot * words + ofs");
  block.ints[at] = 11;
  assertEquals(block.ints[at], 11, "the int view stores the word");
  block.floats[block.index(slot, 1)] = 1;
  assertEquals(block.ints[block.index(slot, 1)], 0x3f800000, "the int view sees the float bits");
  assertEquals(block.floats[block.index(slot, 1)], 1, "the float view reads those bits back");
  assert(block.ints.buffer === block.floats.buffer, "the two views share one buffer");
  assertEquals(block.ints.length, block.capacity * block.words, "the view covers exactly the rows");
  assertEquals(block.floats.length, block.ints.length, "the float view has one float per word");
  assert(!(block.ints.buffer instanceof SharedArrayBuffer), "the default block is not shared");
});

Deno.test("a vec3 is three adjacent words and not a view per slot", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 8, vec3Fields: [1] });
  const slot = entityIndex(world.entities.createOrThrow());
  const origin = block.index(slot, 1);
  assertEquals(block.index(slot, 2), origin + 1, "the second word is the next cell");
  assertEquals(block.index(slot, 3), origin + 2, "the third word is the cell after that");
  assertEquals(block.vec3Fields, [1], "the offset is recorded");
  block.floats[origin] = 2;
  block.floats[origin + 1] = 3;
  block.floats[origin + 2] = 4;
  assertEquals(block.floats[origin], 2, "vec3[0] is the float at the word offset");
  assertEquals(block.floats[origin + 1], 3, "vec3[1] is the next float");
  assertEquals(block.floats[origin + 2], 4, "vec3[2] is the float after that");
  assertEquals(typeof block.index(slot, 1), "number", "addressing a vec3 does not return a view");
});

Deno.test("clearSlot zeros one row and leaves the next slot", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 4 });
  const slot = entityIndex(world.entities.createOrThrow());
  assertEquals(block.ints[block.index(slot, 0)], 0, "a new block's row is already zero");
  block.ints[block.index(slot, 0)] = 9;
  block.ints[block.index(slot, 3)] = 8;
  block.ints[block.index(slot + 1, 0)] = 7;
  block.clearSlot(slot);
  assertEquals(block.ints[block.index(slot, 0)], 0, "clearSlot zeros the first word");
  assertEquals(block.ints[block.index(slot, 3)], 0, "clearSlot zeros the last word");
  assertEquals(block.ints[block.index(slot + 1, 0)], 7, "the next slot is left alone");
  assertThrows(() => block.clearSlot(-1), ArgumentError, "outside");
  assertThrows(() => block.clearSlot(block.capacity), ArgumentError, "outside");
});

Deno.test("diffInto sees a raw word store in slot order", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 4, vec3Fields: [0] });
  world.entities.createAt(asSlotIndex(1));
  world.entities.createAt(asSlotIndex(3));
  const shadow = new Int32Array(block.ints.length);
  const out = new Uint32Array(4);
  block.floats[block.index(3, 1)] = 1;
  block.ints[block.index(1, 0)] = 5;
  const count = block.diffInto(shadow, out);
  assertEquals(count, 2, "both raw stores differ from the zero shadow");
  assertEquals(out[0], 1, "the lower slot is first");
  assertEquals(out[1], 3, "the higher slot is second");
  shadow.set(block.ints);
  assertEquals(block.diffInto(shadow, out), 0, "a copied shadow matches");
});

Deno.test("a snapshot ring restores the word block and diffInto sees it", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 4 });
  const slot = entityIndex(world.entities.createOrThrow());
  const at = block.index(slot, 2);
  const ring = new SnapshotRing([], 2, [block.rows]);
  block.ints[at] = 1;
  ring.capture();
  block.ints[at] = 2;
  ring.capture();
  block.ints[at] = 3;
  ring.restore(2);
  assertEquals(block.ints[at], 1, "age 2 is the older capture");
  ring.restore(1);
  assertEquals(block.ints[at], 2, "age 1 is the latest capture");

  const shadow = new Int32Array(block.ints.length);
  shadow.set(block.ints);
  block.ints[at] = 0;
  const out = new Uint32Array(4);
  assertEquals(block.diffInto(shadow, out), 1, "the raw store differs from the sent shadow");
  assertEquals(out[0], slot, "the restored slot is the one that changed");
  ring.restore();
  assertEquals(block.ints[at], 2, "restore puts the sent word back");
  assertEquals(block.diffInto(shadow, out), 0, "the shadow matches the restored word");
});

Deno.test("createWordBlock rejects a bad spec", () => {
  const world = makeWorld();
  assertThrows(() => createWordBlock(world, { words: 4, vec3Fields: [2] }), SpecError, "three words");
  assertThrows(() => createWordBlock(world, { words: 4, vec3Fields: [1, 1] }), SpecError, "listed twice");
  assertThrows(() => createWordBlock(world, { words: 0 }), SpecError, "positive integer");
  assertThrows(() => createWordBlock({} as World, { words: 4 }), SpecError, "requires a World");
  assertThrows(() => createWordBlock(world, { words: 4, shared: "yes" as never }), SpecError, "boolean");
});

Deno.test({
  name: "createWordBlock uses a SharedArrayBuffer when shared",
  ignore: !SharedPartitionedBuffer.isSupported(),
  fn: async () => {
    const world = makeWorld(true);
    const early = createWordBlock(world, { words: 4 });
    assert(early.shared, "the setting is followed before init too");
    await world.init();
    const block = createWordBlock(world, { words: 4 });
    assert(block.shared, "the block records the opt-in");
    assert(block.ints.buffer instanceof SharedArrayBuffer, "the words live in a SharedArrayBuffer");
    assertEquals(block.ints.length, block.capacity * block.words, "the shared view covers exactly the rows");
    const memory = world.sharedMemory;
    assert(memory !== null, "the world has its own shared columns");
    assert(block.ints.buffer !== memory.buffer, "the block is not the world's column buffer");
    const plain = createWordBlock(world, { words: 4, shared: false });
    assert(!(plain.ints.buffer instanceof SharedArrayBuffer), "an explicit false wins over the world's setting");

    const unshared = makeWorld();
    await unshared.init();
    const opted = createWordBlock(unshared, { words: 4, shared: true });
    assert(opted.ints.buffer instanceof SharedArrayBuffer, "an explicit true wins too");
  },
});

Deno.test({
  name: "createWordBlock shared storage rejects a missing SharedArrayBuffer",
  ignore: SharedPartitionedBuffer.isSupported(),
  fn: () => {
    assertThrows(
      () => createWordBlock(makeWorld(), { words: 4, shared: true }),
      SpecError,
      "SharedArrayBuffer",
    );
  },
});

Deno.test("creating an entity zeroes its row, and destroying one leaves it", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 4 });
  const at = block.index(2, 3);
  const reuse: [string, () => void][] = [
    ["createAt", () => world.entities.createAt(asSlotIndex(2))],
    ["createAt with a bundle", () => world.entities.createAt(asSlotIndex(2), [[Marker]])],
  ];
  let entity = world.entities.createAt(asSlotIndex(2));
  for (const [how, create] of reuse) {
    block.ints[at] = 1234;
    block.ints[block.index(3, 0)] = 5;
    world.entities.destroy(entity);
    assertEquals(block.ints[at], 1234, "destroy leaves the row for the engine");
    create();
    assertEquals(block.ints[at], 0, `${how} zeroes the row`);
    assertEquals(block.ints[block.index(3, 0)], 5, "the next row is left alone");
    entity = Array.from(world.entities.getActive(asSlotIndex(2), asSlotIndex(3)))[0]!;
  }

  // `create` reusing a freed slot, once every other slot is taken.
  while (world.entities.create() !== undefined);
  block.ints[at] = 1234;
  world.entities.destroy(entity);
  world.entities.createOrThrow();
  assertEquals(block.ints[at], 0, "create zeroes a reused slot");
});

Deno.test("a detached word block keeps its rows when slots are reused", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 4 });
  const other = createWordBlock(world, { words: 4 });
  block.detach();
  block.detach();
  block.ints[block.index(2, 0)] = 7;
  other.ints[other.index(2, 0)] = 7;
  world.entities.createAt(asSlotIndex(2));
  assertEquals(block.ints[block.index(2, 0)], 7, "the detached block is left alone");
  assertEquals(other.ints[other.index(2, 0)], 0, "the other block still zeroes its row");
});

Deno.test("rollback does not zero the rows of the entities it gives back", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 4 });
  const entity = world.entities.createAt(asSlotIndex(2));
  block.ints[block.index(2, 0)] = 7;
  const scope = new WorldRollbackScope(world);
  world.entities.destroy(entity);
  scope.restore();
  assertEquals(block.ints[block.index(2, 0)], 7, "restore is not a create");
});

Deno.test("a word block saved beside the world comes back with it", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 4 });
  const live = world.entities.createAt(asSlotIndex(1));
  const freed = world.entities.createAt(asSlotIndex(2));
  block.ints[block.index(1, 0)] = 1;
  block.ints[block.index(2, 3)] = -7;
  block.floats[block.index(2, 1)] = 1.5;
  world.entities.destroy(freed);
  const worldSave = saveWorld(world);
  const blockSave = block.save();
  const saved = block.ints.slice();

  block.ints[block.index(1, 0)] = 9;
  world.entities.createAt(asSlotIndex(5));
  block.ints[block.index(5, 0)] = 9;
  loadWorld(world, worldSave);
  assertEquals(block.ints[block.index(1, 0)], 9, "loadWorld alone leaves the words of a live slot");
  assertEquals(block.ints[block.index(5, 0)], 9, "and of a slot the save does not hold");

  block.load(blockSave);
  assert(world.entities.isActive(live), "the saved entity is back");
  assertEquals(Array.from(block.ints), Array.from(saved), "every row matches the save, free slots included");

  const unaligned = new Uint8Array(blockSave.length + 1);
  unaligned.set(blockSave, 1);
  block.ints.fill(3);
  block.load(unaligned.subarray(1));
  assertEquals(Array.from(block.ints), Array.from(saved), "a save at an odd byte offset loads");
});

Deno.test("WordBlock.load rejects a bad save and writes nothing", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 4 });
  world.entities.createAt(asSlotIndex(1));
  const good = block.save();
  block.ints.fill(3);
  const patched = (offset: number, value: number) => {
    const copy = good.slice();
    new DataView(copy.buffer).setUint32(offset, value, true);
    return copy;
  };
  assertThrows(() => block.load(new Uint8Array(4)), WorldSaveError, "Not a word block save");
  assertThrows(() => block.load(patched(0, 1)), WorldSaveError, "Not a word block save");
  assertThrows(() => block.load(patched(4, 2)), WorldSaveError, "another version");
  assertThrows(() => block.load(patched(8, 5)), WorldSaveError, "words per row");
  assertThrows(() => block.load(patched(12, 9)), WorldSaveError, "holds 8");
  assertThrows(() => block.load(good.subarray(0, good.length - 4)), WorldSaveError, "truncated");
  assert(block.ints.every((word) => word === 3), "no rejected load wrote a word");
});

Deno.test("a ring holding only a word block will not restore inside a create listener", async () => {
  const world = makeWorld();
  await world.init();
  const block = createWordBlock(world, { words: 4 });
  const ring = new SnapshotRing([], 1, [block.rows]);
  ring.capture();
  block.ints[0] = 5;
  const remove = world.entities.onCreate(() => ring.restore());
  assertThrows(() => world.entities.createAt(asSlotIndex(3)), WorldStateError, "must not change the world");
  assertEquals(block.ints[0], 5, "nothing was restored");
  remove();
  world.entities.setReuseVeto(() => {
    ring.restore();
    return false;
  });
  assertThrows(() => world.entities.create(), WorldStateError, "must not change the world");
  assertEquals(block.ints[0], 5, "nor from the reuse veto");
});
