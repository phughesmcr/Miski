/// <reference lib="deno.ns" />

import { ArgumentError, asSlotIndex, entityGeneration, entityIndex, SpecError, World } from "../mod.ts";
import { tagComponent, vec2Component } from "./fixtures.ts";
import { assert, assertEquals, assertStrictEquals, assertThrows } from "./helpers.ts";

const marker = tagComponent("marker");
const position = vec2Component("spot");

async function openWorld(
  options: { reservedSlots?: number; slotPolicy?: "next-fit" | "lowest-free" } = {},
): Promise<World> {
  const world = new World({
    capacity: 8,
    components: [marker, position],
    ...options,
  });
  await world.init();
  return world;
}

Deno.test("createAt occupies a free slot, with a bundle, and leaves the next-fit cursor in place", async () => {
  const world = await openWorld();
  const first = world.entities.createOrThrow();
  assertStrictEquals(entityIndex(first), 0, "ordinary create still starts at slot 0");
  const pinned = world.entities.createAt(asSlotIndex(5), [[position, { x: 4, y: 9 }]]);
  assertStrictEquals(entityIndex(pinned), 5, "the requested slot");
  assertStrictEquals(world.components.getDataOrThrow(position, pinned).x, 4, "bundle data is stored");
  assertStrictEquals(world.components.getDataOrThrow(position, pinned).y, 9, "bundle data is stored");
  const next = world.entities.createOrThrow();
  assertStrictEquals(entityIndex(next), 1, "next-fit continues after slot 0, not after the pinned slot");
  world.entities.destroy(pinned);
  const again = world.entities.createAt(asSlotIndex(5), [[marker]]);
  assertStrictEquals(entityIndex(again), 5, "the same slot can be claimed once it is free");
  assertStrictEquals(entityGeneration(again), 1, "reclaiming the slot bumps its generation");
  assert(world.components.has(marker, again), "the new occupant has the bundle");
  await world.destroy();
});

Deno.test("createAt rejects a live slot and an out-of-range slot without consuming it", async () => {
  const world = await openWorld();
  const live = world.entities.createOrThrow();
  const generation = entityGeneration(live);
  assertThrows(
    () => world.entities.createAt(asSlotIndex(entityIndex(live))),
    ArgumentError,
    "already live",
  );
  assert(world.entities.isActive(live), "the live entity stays active");
  assertStrictEquals(entityGeneration(live), generation, "a rejected claim does not bump the generation");
  assertThrows(() => world.entities.createAt(asSlotIndex(-1)), ArgumentError, "outside");
  assertThrows(() => world.entities.createAt(asSlotIndex(8)), ArgumentError, "outside");
  assertThrows(() => world.entities.createAt(asSlotIndex(1.5)), ArgumentError, "outside");
  assertStrictEquals(world.entities.getActiveCount(), 1, "rejected claims create nothing");
  await world.destroy();
});

Deno.test("a rejected createAt bundle does not consume the slot", async () => {
  const world = await openWorld();
  assertThrows(
    () => world.entities.createAt(asSlotIndex(4), [[marker], [marker]]),
    ArgumentError,
    "Duplicate",
  );
  assertStrictEquals(world.entities.getActiveCount(), 0, "the slot was not taken");
  const entity = world.entities.createAt(asSlotIndex(4), [[marker]]);
  assertStrictEquals(entityIndex(entity), 4, "the slot is still free for a valid claim");
  assert(world.components.has(marker, entity), "the valid bundle is attached");
  await world.destroy();
});

Deno.test("reserved low slots are only issued by createAt", async () => {
  const world = await openWorld({ reservedSlots: 2 });
  assertStrictEquals(world.entities.getAvailableCount(), 6, "reserved slots are not available to create");
  const issued: number[] = [];
  for (let i = 0; i < 6; i++) issued.push(entityIndex(world.entities.createOrThrow()));
  assertEquals(issued, [2, 3, 4, 5, 6, 7], "create stays above the reserved band");
  assertStrictEquals(world.entities.create(), undefined, "eligible slots are exhausted");
  const reserved = world.entities.createAt(asSlotIndex(0));
  assertStrictEquals(entityIndex(reserved), 0, "createAt claims a reserved slot");
  world.entities.destroy(reserved);
  assertStrictEquals(world.entities.create(), undefined, "a freed reserved slot stays out of create");
  const again = world.entities.createAt(asSlotIndex(0));
  assertStrictEquals(entityGeneration(again), 1, "createAt can reuse the reserved slot");
  await world.destroy();
});

Deno.test("a reuse veto skips a slot for create and not for createAt", async () => {
  const world = await openWorld({ slotPolicy: "lowest-free" });
  world.entities.setReuseVeto((slot) => slot === 0 || slot === 2);
  const first = world.entities.createOrThrow();
  assertStrictEquals(entityIndex(first), 1, "the vetoed slot is skipped");
  const pinned = world.entities.createAt(asSlotIndex(0));
  assertStrictEquals(entityIndex(pinned), 0, "createAt ignores the veto");
  world.entities.setReuseVeto(null);
  world.entities.destroy(first);
  const next = world.entities.createOrThrow();
  assertStrictEquals(entityIndex(next), 1, "clearing the veto lets ordinary create take that slot");
  await world.destroy();
});

Deno.test("lowest-free create reissues the smallest eligible hole", async () => {
  const world = await openWorld({ slotPolicy: "lowest-free", reservedSlots: 1 });
  const created = [0, 1, 2].map(() => world.entities.createOrThrow());
  assertEquals(
    created.map((entity) => entityIndex(entity)),
    [1, 2, 3],
    "ordinary create starts above the reserved band",
  );
  world.entities.destroy(created[1]!);
  const reused = world.entities.createOrThrow();
  assertStrictEquals(entityIndex(reused), 2, "the smallest eligible hole is reissued");
  await world.destroy();
});

Deno.test("slot options reject a malformed reserved band or policy", () => {
  const components = [marker];
  assertThrows(
    () => new World({ capacity: 8, components, reservedSlots: -1 }),
    SpecError,
    "reservedSlots",
  );
  assertThrows(
    () => new World({ capacity: 8, components, reservedSlots: 9 }),
    SpecError,
    "reservedSlots",
  );
  assertThrows(
    () => new World({ capacity: 8, components, slotPolicy: "lifo" as "next-fit" }),
    SpecError,
    "slotPolicy",
  );
});
