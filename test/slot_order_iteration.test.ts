/// <reference lib="deno.ns" />

import { entityIndex, loadWorld, saveWorld, type World, WorldRollbackScope } from "../mod.ts";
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
