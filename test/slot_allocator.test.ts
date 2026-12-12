/// <reference lib="deno.ns" />

import { SlotAllocator } from "../src/entity/slot-allocator.ts";
import { assert, assertEquals, assertStrictEquals } from "./helpers.ts";

function acquireAll(allocator: SlotAllocator, count: number): number[] {
  return Array.from({ length: count }, () => allocator.acquire());
}

Deno.test("SlotAllocator hands out slots in order and returns -1 when full", () => {
  const allocator = new SlotAllocator(5);
  assertStrictEquals(allocator.size, 5, "size");
  assertStrictEquals(allocator.occupiedCount, 0, "starts empty");
  assertEquals(acquireAll(allocator, 5), [0, 1, 2, 3, 4], "fresh slots in ascending order");
  assertStrictEquals(allocator.occupiedCount, 5, "every slot occupied");
  assertStrictEquals(allocator.cursor, 0, "the cursor wraps after the last slot");
  assertStrictEquals(allocator.acquire(), -1, "a full allocator returns -1");
  assertStrictEquals(allocator.occupiedCount, 5, "a failed acquire changes nothing");
});

Deno.test("SlotAllocator is next-fit: a freed slot is reissued only once the cursor sweeps back to it", () => {
  const allocator = new SlotAllocator(4);
  acquireAll(allocator, 3);
  allocator.release(0);
  assertStrictEquals(allocator.cursor, 3, "release leaves the cursor alone");
  assertStrictEquals(allocator.acquire(), 3, "the untouched slot after the cursor comes first");
  assertStrictEquals(allocator.acquire(), 0, "then the search wraps to the freed slot");
  assertStrictEquals(allocator.cursor, 1, "the cursor moves past the slot it issued");

  allocator.release(2);
  allocator.release(1);
  assertStrictEquals(allocator.acquire(), 1, "the first free slot at or after the cursor");
  assertStrictEquals(allocator.acquire(), 2, "then the next one");
  assertStrictEquals(allocator.acquire(), -1, "full again");
});

Deno.test("SlotAllocator spreads create-then-destroy churn over every free slot", () => {
  const allocator = new SlotAllocator(8);
  const issued: number[] = [];
  for (let i = 0; i < 16; i++) {
    const slot = allocator.acquire();
    issued.push(slot);
    allocator.release(slot);
  }
  assertEquals(issued, [0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7], "churn rotates instead of reusing one slot");
  assertStrictEquals(allocator.occupiedCount, 0, "every slot released");
});

Deno.test("SlotAllocator release of a free slot is a no-op", () => {
  const allocator = new SlotAllocator(4);
  allocator.acquire();
  allocator.release(2);
  assertStrictEquals(allocator.occupiedCount, 1, "releasing a free slot does not change the count");
  allocator.release(0);
  allocator.release(0);
  assertStrictEquals(allocator.occupiedCount, 0, "a double release counts once");
  assert(!allocator.isOccupied(0), "slot 0 is free");
});

Deno.test("SlotAllocator reports occupied slots within clamped bounds", () => {
  const allocator = new SlotAllocator(40);
  acquireAll(allocator, 40);
  for (const slot of [0, 3, 31, 32, 39]) allocator.release(slot);
  const out = new Uint32Array(40);
  const count = allocator.occupiedIndicesInto(out);
  assertStrictEquals(count, 35, "every occupied slot by default");
  assert(!Array.from(out.subarray(0, count)).some((slot) => [0, 3, 31, 32, 39].includes(slot)), "free slots skipped");
  assertEquals(Array.from(out.subarray(0, allocator.occupiedIndicesInto(out, 29, 35))), [29, 30, 33, 34], "a range");
  assertEquals(
    Array.from(out.subarray(0, allocator.occupiedIndicesInto(out, -5, 100))).length,
    35,
    "bounds are clamped to the allocator",
  );
  assertStrictEquals(allocator.occupiedIndicesInto(out, 10, 10), 0, "an empty range writes nothing");
  assertStrictEquals(allocator.occupiedIndicesInto(out, 20, 10), 0, "a reversed range writes nothing");
  assert(allocator.isOccupied(1) && !allocator.isOccupied(31), "isOccupied reads the bitmap");
});

Deno.test("SlotAllocator words are live and toUint32Array is a copy", () => {
  const allocator = new SlotAllocator(33);
  const copy = allocator.toUint32Array();
  const live = allocator.words;
  allocator.acquire();
  assertStrictEquals(live[0], 1, "the live view sees the acquisition");
  assertStrictEquals(copy[0], 0, "the copy does not");
  assertStrictEquals(copy.length, 2, "33 slots need two words");
});

Deno.test("SlotAllocator restore replays allocation order from occupancy and cursor", () => {
  const source = new SlotAllocator(10);
  acquireAll(source, 7);
  for (const slot of [1, 4, 5]) source.release(slot);
  const occupancy = source.toUint32Array();
  const cursor = source.cursor;
  const expected = acquireAll(source, 6);

  const replay = new SlotAllocator(10);
  acquireAll(replay, 2);
  replay.restore(occupancy, cursor);
  assertStrictEquals(replay.occupiedCount, 4, "the count is recomputed from the bitmap");
  assertStrictEquals(replay.cursor, cursor, "the cursor is restored");
  assertEquals(acquireAll(replay, 6), expected, "the same slots are issued in the same order");
});

Deno.test("SlotAllocator acquireAt claims a free slot and rejects a live or out-of-range one", () => {
  const allocator = new SlotAllocator(4);
  assert(allocator.acquireAt(2), "a free slot can be claimed");
  assertStrictEquals(allocator.cursor, 0, "acquireAt leaves the next-fit cursor alone");
  assertStrictEquals(allocator.acquire(), 0, "ordinary acquire still starts at the cursor");
  assert(!allocator.acquireAt(2), "a live slot is rejected");
  assert(!allocator.acquireAt(-1) && !allocator.acquireAt(4) && !allocator.acquireAt(1.5), "out of range is rejected");
  assertStrictEquals(allocator.occupiedCount, 2, "rejected claims change nothing");
});

Deno.test("SlotAllocator reserved slots are skipped by acquire and claimed by acquireAt", () => {
  const allocator = new SlotAllocator(5, { reserved: 2 });
  assertStrictEquals(allocator.reserved, 2, "reserved band");
  assertEquals(acquireAll(allocator, 3), [2, 3, 4], "ordinary acquire stays above the band");
  assertStrictEquals(allocator.acquire(), -1, "the eligible slots are full");
  assertStrictEquals(allocator.acquirableCount(), 0, "reserved free slots are not acquirable");
  assert(allocator.acquireAt(0) && allocator.acquireAt(1), "acquireAt claims the reserved band");
  assertStrictEquals(allocator.acquire(), -1, "still nothing eligible");
  allocator.release(3);
  assertStrictEquals(allocator.acquire(), 3, "a freed eligible slot is issued");
});

Deno.test("SlotAllocator veto skips a free slot until it is cleared, and acquireAt ignores it", () => {
  const allocator = new SlotAllocator(4);
  const blocked = new Set<number>([0, 1]);
  allocator.setReuseVeto((slot) => blocked.has(slot));
  assertEquals(acquireAll(allocator, 2), [2, 3], "vetoed slots are skipped");
  assertStrictEquals(allocator.acquire(), -1, "every other slot is occupied");
  assertStrictEquals(allocator.acquirableCount(), 0, "vetoed free slots are not acquirable");
  assert(allocator.acquireAt(0), "acquireAt ignores the veto");
  blocked.delete(1);
  allocator.release(2);
  assertStrictEquals(allocator.acquire(), 1, "a slot is issued once the veto lets it go");
  allocator.setReuseVeto(null);
  allocator.release(3);
  assertStrictEquals(allocator.acquire(), 2, "clearing the veto resumes next-fit at the cursor");
  assertStrictEquals(allocator.acquire(), 3, "then the slot freed above the cursor");
});

Deno.test("SlotAllocator lowest-free takes the smallest eligible slot", () => {
  const allocator = new SlotAllocator(5, { policy: "lowest-free", reserved: 1 });
  assertStrictEquals(allocator.policy, "lowest-free", "policy");
  assertEquals(acquireAll(allocator, 3), [1, 2, 3], "lowest free above the reserved band");
  allocator.release(2);
  allocator.release(1);
  assertStrictEquals(allocator.cursor, 0, "lowest-free does not move the next-fit cursor");
  assertStrictEquals(allocator.acquire(), 1, "the smallest eligible hole is reissued");
  assertStrictEquals(allocator.acquire(), 2, "then the next hole");
  allocator.setReuseVeto((slot) => slot === 4);
  assertStrictEquals(allocator.acquire(), -1, "the only remaining slot is vetoed");
  assert(allocator.acquireAt(0), "the reserved slot is still claimable");
});

Deno.test("SlotAllocator restore masks bits past the size and resets an invalid cursor to 0", () => {
  const allocator = new SlotAllocator(40);
  allocator.restore([0xffffffff, 0xffffffff], 5);
  assertStrictEquals(allocator.occupiedCount, 40, "bits past slot 39 are dropped");
  assertStrictEquals(allocator.acquire(), -1, "full");

  for (const cursor of [-1, 40, 1.5, Number.NaN]) {
    allocator.restore([0b10], cursor);
    assertStrictEquals(allocator.cursor, 0, `cursor ${cursor} restarts at slot 0`);
    assertStrictEquals(allocator.occupiedCount, 1, "missing words read as empty");
    assertStrictEquals(allocator.acquire(), 0, "the search starts at slot 0");
  }
});

Deno.test("SlotAllocator keeps a high-water mark that release does not lower and restore recomputes", () => {
  const allocator = new SlotAllocator(70);
  acquireAll(allocator, 3);
  assertStrictEquals(allocator.highWater, 3, "acquire raises the mark");
  allocator.release(2);
  assertStrictEquals(allocator.highWater, 3, "release keeps it");
  const occupancy = new Uint32Array(3);
  occupancy[2] = 1 << 3; // slot 67
  allocator.restore(occupancy, 0, 10);
  assertStrictEquals(allocator.highWater, 68, "restore raises a stale mark to the top occupied slot");
  allocator.restore(new Uint32Array(3), 0, 10);
  assertStrictEquals(allocator.highWater, 10, "restore keeps a higher mark with a trailing hole");
  allocator.restore(new Uint32Array(3), 0);
  assertStrictEquals(allocator.highWater, 0, "restore with no mark starts from occupancy");
});

Deno.test("SlotAllocator running reserved count matches a recount through acquire, acquireAt, release and restore", () => {
  const size = 70;
  const reserved = 37;
  const allocator = new SlotAllocator(size, { reserved });
  const recount = () => {
    let inBand = 0;
    let freeAbove = 0;
    for (let slot = 0; slot < size; slot++) {
      if (slot < reserved) inBand += allocator.isOccupied(slot) ? 1 : 0;
      else freeAbove += allocator.isOccupied(slot) ? 0 : 1;
    }
    return { inBand, freeAbove };
  };
  let seed = 12345;
  const next = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n;
  for (let step = 0; step < 4_000; step++) {
    const op = next(10);
    if (op < 4) allocator.acquire();
    else if (op < 6) allocator.acquireAt(next(size));
    else if (op < 9) allocator.release(next(size));
    else allocator.restore(allocator.toUint32Array(), next(size));
    const { inBand, freeAbove } = recount();
    assertStrictEquals(allocator.reservedOccupiedCount, inBand, `reserved count after step ${step}`);
    assertStrictEquals(allocator.acquirableCount(), freeAbove, `acquirable count after step ${step}`);
    assertStrictEquals(allocator.canAcquire(freeAbove), true, `canAcquire(free) after step ${step}`);
    assertStrictEquals(allocator.canAcquire(freeAbove + 1), false, `canAcquire(free + 1) after step ${step}`);
  }
});

Deno.test("SlotAllocator canAcquire stops asking the veto once enough slots are eligible", () => {
  const allocator = new SlotAllocator(1_024);
  let calls = 0;
  allocator.setReuseVeto(() => {
    calls++;
    return false;
  });
  assert(allocator.canAcquire(3), "three slots fit");
  assertStrictEquals(calls, 3, "only the first three free slots are checked");
});

Deno.test("SlotAllocator skips a slot the veto occupied while it was being asked about it", () => {
  const allocator = new SlotAllocator(4);
  allocator.setReuseVeto((slot) => {
    if (slot === 0) allocator.acquireAt(0);
    return false;
  });
  assertStrictEquals(allocator.acquire(), 1, "slot 0 is live after the veto answers, so it is not issued again");
  assertStrictEquals(allocator.occupiedCount, 2, "slot 0 once, slot 1 once");
});
