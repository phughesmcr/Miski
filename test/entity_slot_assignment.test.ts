/// <reference lib="deno.ns" />

import {
  ArgumentError,
  asSlotIndex,
  CapacityError,
  CommandBuffer,
  Component,
  createEcsWorld,
  type Entity,
  entityGeneration,
  entityIndex,
  loadWorld,
  Prefab,
  Relation,
  saveWorld,
  SpecError,
  World,
  WorldRollbackScope,
  WorldStateError,
} from "../mod.ts";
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

Deno.test("a reuse veto that changes the world throws a WorldStateError and leaves allocation intact", async () => {
  const world = await openWorld();
  const live = world.entities.createOrThrow([[marker]]);
  const prefab = new Prefab({ name: "vetoPrefab", components: [[marker]] });
  const attempts: Array<() => unknown> = [
    () => world.entities.create(),
    () => world.entities.create([[marker]]),
    () => world.entities.createAt(asSlotIndex(6)),
    () => world.entities.destroy(live),
    () => world.components.add(position, live, { x: 1, y: 1 }),
    () => world.components.remove(marker, live),
    () => world.entities.instantiate(prefab),
    () => world.entities.instantiateMany(prefab, 2),
    () => world.entities.setReuseVeto(null),
  ];
  for (let i = 0; i < attempts.length; i++) {
    let reads = 0;
    world.entities.setReuseVeto(() => {
      reads += world.entities.getActiveCount();
      attempts[i]!();
      return false;
    });
    assertThrows(() => world.entities.create([[marker]]), WorldStateError, "reuse veto must not change the world");
    assert(reads > 0, `attempt ${i}: the veto may still read the world`);
    world.entities.setReuseVeto(null);
    assertStrictEquals(world.entities.getActiveCount(), 1, `attempt ${i}: nothing was created or destroyed`);
    assert(world.entities.isActive(live), `attempt ${i}: the live entity survives`);
    assert(!world.components.has(position, live), `attempt ${i}: no component was added`);
  }
  const next = world.entities.createOrThrow([[marker]]);
  assert(entityIndex(next) !== entityIndex(live), "the next create takes a fresh slot");
  assertStrictEquals(world.entities.getActiveCount(), 2, "two distinct live entities");
  await world.destroy();
});

Deno.test("a reuse veto cannot change relation pairs or load a save", async () => {
  const likes = new Relation({ name: "vetoLikes", schema: { weight: Float32Array } });
  const world = new World({ capacity: 8, components: [likes] });
  await world.init();
  const source = world.entities.createOrThrow();
  const first = world.entities.createOrThrow();
  const second = world.entities.createOrThrow();
  world.relations.add(likes, source, first, { weight: 1 });
  const bytes = saveWorld(world);
  const attempts: Array<() => unknown> = [
    // A second pair never touches the presence tag, so it needs its own guard.
    () => world.relations.add(likes, source, second),
    () => world.relations.add(likes, second, first),
    () => world.relations.add(likes, source, first, { weight: 2 }),
    () => world.relations.remove(likes, source, first),
    () => world.relations.removeAll(likes, source),
    () => loadWorld(world, bytes),
  ];
  for (let i = 0; i < attempts.length; i++) {
    world.entities.setReuseVeto(() => {
      attempts[i]!();
      return false;
    });
    assertThrows(() => world.entities.create(), WorldStateError, "reuse veto must not change the world");
    world.entities.setReuseVeto(null);
    assert(world.relations.has(likes, source, first), `attempt ${i}: the pair survives`);
    assert(!world.relations.has(likes, source, second), `attempt ${i}: no second pair was added`);
    assert(!world.relations.has(likes, second, first), `attempt ${i}: no new source was added`);
    assertStrictEquals(world.relations.getData(likes, source, first)!.weight, 1, `attempt ${i}: data is unchanged`);
  }
  await world.destroy();
});

Deno.test("a throwing reuse veto does not leave the world locked", async () => {
  const world = await openWorld();
  world.entities.setReuseVeto(() => {
    throw new Error("veto failed");
  });
  assertThrows(() => world.entities.create(), Error, "veto failed");
  world.entities.setReuseVeto(null);
  const entity = world.entities.createOrThrow([[marker]]);
  world.entities.destroy(entity);
  await world.destroy();
});

Deno.test("bundle create and prefab spawns take reserved and vetoed slots directly and report a full world", async () => {
  const world = await openWorld({ reservedSlots: 2 });
  world.entities.setReuseVeto((slot) => slot === 7);
  const prefab = new Prefab({ name: "fillPrefab", components: [[marker]] });
  const created: Entity[] = [];
  created.push(world.entities.createOrThrow([[marker]]));
  created.push(world.entities.instantiateOrThrow(prefab));
  const many = world.entities.instantiateManyOrThrow(prefab, 2);
  for (let i = 0; i < many.count; i++) created.push(many.entities[i]! as Entity);
  assertEquals(
    created.map((entity) => entityIndex(entity)),
    [2, 3, 4, 5],
    "slots past the band, in order",
  );
  assertStrictEquals(world.entities.getAvailableCount(), 1, "slot 6 is left; 7 is vetoed");
  assertStrictEquals(world.entities.instantiateMany(prefab, 2), undefined, "two do not fit");
  assertThrows(() => world.entities.instantiateManyOrThrow(prefab, 2), CapacityError, "1 of 8 slots free");
  assertStrictEquals(world.entities.getActiveCount(), 4, "a failed instantiateMany creates nothing");
  assertStrictEquals(entityIndex(world.entities.createOrThrow([[marker]])), 6, "the last eligible slot");
  assertStrictEquals(world.entities.create([[marker]]), undefined, "create(bundle) reports full");
  assertThrows(() => world.entities.createOrThrow([[marker]]), CapacityError, "at capacity");
  assertStrictEquals(world.entities.instantiate(prefab), undefined, "instantiate reports full");
  assertThrows(() => world.entities.instantiateOrThrow(prefab), CapacityError, "at capacity");
  assertStrictEquals(world.entities.getActiveCount(), 5, "full attempts create nothing");
  await world.destroy();
});

Deno.test("the available count follows the reserved band through createAt, rollback and load", async () => {
  const reservedSlots = 3;
  const world = await openWorld({ reservedSlots });
  const expectAvailable = (target: World, label: string) => {
    let above = 0;
    for (const entity of target.entities.getActive()) if (entityIndex(entity) >= reservedSlots) above++;
    assertStrictEquals(target.entities.getAvailableCount(), 8 - reservedSlots - above, label);
  };
  world.entities.createAt(asSlotIndex(0));
  world.entities.createAt(asSlotIndex(2), [[marker]]);
  const ordinary = world.entities.createOrThrow();
  expectAvailable(world, "after createAt and create");
  const scope = new WorldRollbackScope(world);
  world.entities.createAt(asSlotIndex(1));
  world.entities.destroy(ordinary);
  world.entities.createOrThrow([[marker]]);
  expectAvailable(world, "inside the rollback scope");
  scope.restore();
  expectAvailable(world, "after rollback");
  assertStrictEquals(world.entities.getAvailableCount(), 4, "slots 4..7 are free past the band");
  const bytes = saveWorld(world);
  const target = await openWorld({ reservedSlots });
  target.entities.createAt(asSlotIndex(1));
  loadWorld(target, bytes);
  expectAvailable(target, "after load");
  assertStrictEquals(target.entities.createAt(asSlotIndex(1)) !== undefined, true, "slot 1 is free after load");
  expectAvailable(target, "after createAt on the loaded world");
  await world.destroy();
  await target.destroy();
});

Deno.test("createEcsWorld forwards reservedSlots and slotPolicy to its World", async () => {
  const ecs = createEcsWorld({
    capacity: 8,
    components: { Position: { x: Float32Array } },
    reservedSlots: 2,
    slotPolicy: "lowest-free",
  });
  await ecs.init();
  const first = ecs.spawnOrThrow({ Position: { x: 1 } });
  const second = ecs.spawnOrThrow({ Position: { x: 2 } });
  assertStrictEquals(entityIndex(first), 2, "the reserved band is skipped");
  ecs.world.entities.destroy(first);
  const third = ecs.spawnOrThrow({ Position: { x: 3 } });
  assertStrictEquals(entityIndex(third), 2, "lowest-free reissues the smallest hole");
  assertStrictEquals(entityIndex(second), 3, "second slot");
  assertThrows(() => createEcsWorld({ capacity: 8, components: {}, reservedSlots: 9 }), SpecError, "reservedSlots");
  await ecs.world.destroy();
});

Deno.test("a create listener hears every way of creating an entity, and no restore", async () => {
  const marker = new Component({ name: "listenerMarker" });
  const world = new World({ capacity: 16, components: [marker] });
  await world.init();
  const heard: number[] = [];
  const remove = world.entities.onCreate((slot) => heard.push(slot));
  const prefab = new Prefab({ components: [[marker]] });

  const first = world.entities.createOrThrow();
  world.entities.createAt(asSlotIndex(9));
  world.entities.create([[marker]]);
  world.entities.instantiateMany(prefab, 2);
  world.entities.instantiate(prefab);
  const commands = new CommandBuffer(world);
  commands.spawn([[marker]]);
  commands.flush();
  const live = Array.from(world.entities.getActive(), (entity) => entityIndex(entity)).sort((a, b) => a - b);
  assertEquals([...heard].sort((a, b) => a - b), live, "once per created slot");

  const save = saveWorld(world);
  const scope = new WorldRollbackScope(world);
  world.entities.destroy(first);
  heard.length = 0;
  scope.restore();
  loadWorld(world, save);
  assertEquals(heard, [], "restored entities are not new");

  remove();
  remove();
  world.entities.createOrThrow();
  assertEquals(heard, [], "a removed listener is not called");
});

Deno.test("a create listener cannot change the world, and a throwing one frees the slot", async () => {
  const marker = new Component({ name: "listenerGuardMarker" });
  const world = new World({ capacity: 16, components: [marker] });
  await world.init();
  assertThrows(() => world.entities.onCreate(null as never), ArgumentError, "must be a function");

  const remove = world.entities.onCreate(() => world.entities.create());
  assertThrows(() => world.entities.createOrThrow(), WorldStateError, "must not change the world");
  assertEquals(world.entities.getActiveCount(), 0, "the failed create holds no slot");
  assertThrows(() => world.entities.createAt(asSlotIndex(4), [[marker]]), WorldStateError, "must not change");
  assertEquals(world.entities.getActiveCount(), 0, "nor does a failed bundle create");

  remove();
  world.entities.createAt(asSlotIndex(4), [[marker]]);
  assertEquals(world.entities.getActiveCount(), 1, "the world is usable again");
});

Deno.test("a create listener that throws partway through a batch leaves no entity", async () => {
  const marker = new Component({ name: "listenerBatchMarker" });
  const world = new World({ capacity: 16, components: [marker] });
  await world.init();
  let calls = 0;
  world.entities.onCreate(() => {
    if (++calls === 3) throw new Error("third");
  });
  const prefab = new Prefab({ components: [[marker]] });
  assertThrows(() => world.entities.instantiateMany(prefab, 4), Error, "third");
  assertEquals(world.entities.getActiveCount(), 0, "the earlier instances are undone");
});
