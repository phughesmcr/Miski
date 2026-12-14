/// <reference lib="deno.ns" />

import { asSlotIndex, Component, createEcsWorld, entityIndex, Query, System, World, WorldStateError } from "../mod.ts";
import { createWordBlock } from "../src/quake-compat/mod.ts";
import { assert, assertEquals, assertThrows } from "./helpers.ts";

const Edict = new Component({ name: "initSyncEdict" });

function makeWorld(): World {
  return new World({ capacity: 8, components: [Edict] });
}

function makeSystem(init: () => void): System<Record<never, never>, [], void> {
  return new System({
    name: "initSyncSystem",
    query: new Query({ all: [Edict] }),
    callback: () => {},
    init,
  });
}

Deno.test("initSync makes a world with no systems ready before it returns", async () => {
  const world = makeWorld();
  const waiting = world.onReady();
  assertThrows(() => world.entities.create(), WorldStateError, "not been initialized");
  world.initSync();
  assertEquals(world.state, "initialized", "the state is set on return");
  const entity = world.entities.createOrThrow();
  assert(world.entities.isActive(entity), "an entity can be created on the next line");
  world.refresh();
  await waiting;
  await world.onReady();
  await world.destroy();
  assertEquals(world.state, "destroyed", "destroy works");
});

Deno.test("initSync and init are one-shot", async () => {
  const world = makeWorld();
  world.initSync();
  assertThrows(() => world.initSync(), WorldStateError, "already been initialized");
  let rejected: unknown;
  await world.init().catch((error) => rejected = error);
  assert(rejected instanceof WorldStateError, "init() rejects after initSync()");
  await world.destroy();
  assertThrows(() => world.initSync(), WorldStateError, "already been destroyed");

  const other = makeWorld();
  const initializing = other.init();
  assertThrows(() => other.initSync(), WorldStateError, "already been initialized");
  await initializing;
});

Deno.test("initSync refuses a world with a system and leaves it for init", async () => {
  const world = makeWorld();
  let inits = 0;
  world.systems.register(makeSystem(() => inits++));
  assertThrows(() => world.initSync(), WorldStateError, "no systems");
  assertEquals(world.state, "uninitialized", "the refusal changes nothing");
  assertEquals(inits, 0, "no hook ran");
  await world.init();
  assertEquals(inits, 1, "init() still runs the hook");
  await world.destroy();
});

Deno.test("a system registered after initSync is initialized as a late registration", async () => {
  const world = makeWorld();
  world.initSync();
  let inits = 0;
  world.systems.register(makeSystem(() => inits++));
  assertEquals(inits, 1, "the hook ran at registration");
  await world.onReady();
  await world.destroy();
});

Deno.test("createEcsWorld has initSync", () => {
  const game = createEcsWorld({ capacity: 8, components: {}, tags: { edict: true } });
  game.initSync();
  assertEquals(game.world.state, "initialized", "the wrapped world is ready");
  assert(game.spawn({ edict: true }) !== undefined, "it can spawn at once");
});

Deno.test("a synchronous edict table: reserved slots, lowest-free, a reuse veto and a word block", () => {
  const world = new World({ capacity: 8, components: [Edict], reservedSlots: 3, slotPolicy: "lowest-free" });
  const block = createWordBlock(world, { words: 4 });
  world.initSync();
  let delayed = -1;
  world.entities.setReuseVeto((slot) => slot === delayed);

  for (let slot = 0; slot < 3; slot++) world.entities.createAt(asSlotIndex(slot));
  const first = world.entities.createOrThrow();
  const second = world.entities.createOrThrow();
  assertEquals(entityIndex(first), 3, "create starts above the reserved slots");
  assertEquals(entityIndex(second), 4, "and takes the lowest free slot");

  block.ints[block.index(3, 0)] = 7;
  world.entities.destroy(first);
  assert(!world.entities.isActive(first), "the handle is stale");
  assertEquals(block.ints[block.index(3, 0)], 7, "destroy keeps the row");

  delayed = 3;
  assertEquals(entityIndex(world.entities.createOrThrow()), 5, "the vetoed slot is skipped");
  delayed = -1;
  const reused = world.entities.createOrThrow();
  assertEquals(entityIndex(reused), 3, "the slot is reused once the veto lifts");
  assertEquals(block.ints[block.index(3, 0)], 0, "create zeroes the row");
});
