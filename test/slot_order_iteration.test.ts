/// <reference lib="deno.ns" />

import { asSlotIndex, entityIndex, loadWorld, Prefab, saveWorld, World, WorldRollbackScope } from "../mod.ts";
import { createTestWorld, tagComponent } from "./fixtures.ts";
import { assert, assertEquals, assertStrictEquals } from "./helpers.ts";

function indicesOf(world: World): number[] {
  const indices: number[] = [];
  for (const entity of world.entities.inSlotOrder()) indices.push(entityIndex(entity));
  return indices;
}

Deno.test("inSlotOrder yields ascending slots and skips holes", async () => {
  const world = await createTestWorld([tagComponent("a")], 8);
  const entities = [0, 1, 2, 3].map(() => world.entities.createOrThrow());
  world.entities.destroy(entities[1]!);
  world.entities.destroy(entities[3]!);
  assertEquals(indicesOf(world), [0, 2], "holes are skipped, remaining slots stay in order");
  assertStrictEquals(world.entities.highWater, 4, "destroying the top entity does not lower the mark");
  await world.destroy();
});

Deno.test("inSlotOrder tolerates destroy and create ahead of the cursor", async () => {
  const world = await createTestWorld([tagComponent("a")], 8);
  const first = world.entities.createOrThrow();
  const second = world.entities.createOrThrow();
  const third = world.entities.createOrThrow();
  const iter = world.entities.inSlotOrder();
  assertStrictEquals(iter.next().value, first, "slot 0");
  world.entities.destroy(first);
  world.entities.destroy(third);
  const created = world.entities.createOrThrow();
  assertStrictEquals(entityIndex(created), 3, "next-fit issues the slot after the cursor");
  assertStrictEquals(iter.next().value, second, "the next live slot is not skipped");
  assertStrictEquals(iter.next().value, created, "a slot claimed at or above the cursor is visited");
  assertEquals(iter.next().done, true, "the destroyed slot is not visited");
  assert(!world.entities.isActive(third), "the destroyed entity stayed dead");
  await world.destroy();
});

Deno.test("rollback restores the high-water mark and a save drops a trailing hole", async () => {
  const world = await createTestWorld([tagComponent("a")], 8);
  const kept = [world.entities.createOrThrow(), world.entities.createOrThrow()];
  const top = world.entities.createOrThrow();
  world.entities.destroy(top);
  assertStrictEquals(world.entities.highWater, 3, "the freed top slot stays inside the mark");
  {
    using scope = new WorldRollbackScope(world);
    world.entities.createOrThrow();
    assertStrictEquals(world.entities.highWater, 4, "a speculative create extends the mark");
    scope.restore();
  }
  assertStrictEquals(world.entities.highWater, 3, "rollback puts the mark back, trailing hole included");
  assertEquals(indicesOf(world), [0, 1], "only the entities live at capture are walked");
  const bytes = saveWorld(world);
  world.entities.createOrThrow();
  assertStrictEquals(world.entities.highWater, 4, "the mark grew again");
  loadWorld(world, bytes);
  assertStrictEquals(world.entities.highWater, 2, "a load recomputes the mark from the highest live slot");
  assertEquals(indicesOf(world), kept.map((entity) => entityIndex(entity)), "the loaded entities walk in slot order");
  await world.destroy();
});

/** One past the highest live slot, from the packed snapshot. */
function occupiedMark(world: World): number {
  let mark = 0;
  for (const entity of world.entities.getActive()) mark = Math.max(mark, entityIndex(entity) + 1);
  return mark;
}

/** Assert the mark covers every live slot and the slot-order walk matches the packed snapshot. */
function assertWalkMatches(world: World, expectedMark: number, route: string): void {
  assertStrictEquals(world.entities.highWater, expectedMark, `${route}: highWater`);
  assert(world.entities.highWater >= occupiedMark(world), `${route}: highWater covers the top live slot`);
  const active = [...world.entities.getActive()].map((entity) => entityIndex(entity));
  assertEquals(indicesOf(world), active, `${route}: inSlotOrder sees every live entity`);
}

Deno.test("highWater follows the occupied slots through every creation route", async () => {
  const a = tagComponent("a");
  const world = await createTestWorld([a], 64);
  const prefab = new Prefab({ components: [[a]] });
  world.entities.createOrThrow();
  world.entities.createOrThrow();
  assertWalkMatches(world, 2, "create");
  world.entities.createOrThrow([[a]]);
  assertWalkMatches(world, 3, "bundle create");
  world.entities.instantiateOrThrow(prefab);
  assertWalkMatches(world, 4, "prefab instantiate");
  world.entities.instantiateManyOrThrow(prefab, 30);
  assertWalkMatches(world, 34, "prefab instantiateMany across a word boundary");
  {
    using scope = new WorldRollbackScope(world);
    world.entities.instantiateManyOrThrow(prefab, 10);
    assertWalkMatches(world, 44, "speculative instantiateMany");
    scope.restore();
  }
  assertWalkMatches(world, 34, "rollback restore");
  const saved = saveWorld(world);
  world.entities.createOrThrow([[a]]);
  assertWalkMatches(world, 35, "bundle create after rollback");
  loadWorld(world, saved);
  assertWalkMatches(world, 34, "load");
  world.entities.createOrThrow();
  assertWalkMatches(world, 35, "create after load");
  await world.destroy();
});

Deno.test("inSlotOrder skips whole free words and stops at the mark", async () => {
  const world = await createTestWorld([tagComponent("a")], 200);
  const entities = Array.from({ length: 140 }, () => world.entities.createOrThrow());
  for (const entity of entities) {
    const slot = entityIndex(entity);
    if (slot !== 0 && slot !== 31 && slot !== 32 && slot !== 95 && slot !== 139) world.entities.destroy(entity);
  }
  assertEquals(indicesOf(world), [0, 31, 32, 95, 139], "sparse slots on and across word edges");
  world.entities.destroy(entities[139]!);
  assertEquals(indicesOf(world), [0, 31, 32, 95], "a destroyed top slot is not walked");
  assertStrictEquals(world.entities.highWater, 140, "the mark keeps the trailing hole");
  await world.destroy();
});

Deno.test("createAt, reserved slots and lowest-free raise highWater and are walked by inSlotOrder", async () => {
  const a = tagComponent("a");
  const world = new World({ capacity: 16, components: [a], reservedSlots: 2, slotPolicy: "lowest-free" });
  await world.init();
  world.entities.createAt(asSlotIndex(0));
  assertStrictEquals(world.entities.highWater, 1, "createAt in the reserved band raises the mark from zero");
  assertEquals(indicesOf(world), [0], "the reserved entity is walked");
  const lowest = world.entities.createOrThrow();
  assertStrictEquals(entityIndex(lowest), 2, "lowest-free takes the first slot above the reserved band");
  assertStrictEquals(world.entities.highWater, 3, "the lowest-free route raises the mark");
  const far = world.entities.createAt(asSlotIndex(9), [[a]]);
  assertStrictEquals(world.entities.highWater, 10, "createAt above the mark raises it");
  assertEquals(indicesOf(world), [0, 2, 9], "every created entity is walked in slot order");
  world.entities.destroy(far);
  assertEquals(indicesOf(world), [0, 2], "a destroyed createAt top slot is not walked");
  assertStrictEquals(world.entities.highWater, 10, "destroying the top does not lower the mark");
  await world.destroy();
});
