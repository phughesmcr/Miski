import { BooleanArray } from "@phughesmcr/booleanarray";

import { SpecError } from "@/errors.ts";

/**
 * How {@link SlotAllocator.acquire} picks a free slot.
 *
 * `next-fit` (the default) spreads reuse so a slot's 15-bit generation wraps only after the allocator has swept the
 * free slots. `lowest-free` always takes the smallest eligible slot, which is what an engine wants for stable low
 * indices, and wraps a generation as fast as that one slot is freed and reissued.
 */
export type SlotAllocationPolicy = "next-fit" | "lowest-free";

/** Construction options for {@link SlotAllocator}. */
export type SlotAllocatorOptions = {
  /**
   * Slots in `[0, reserved)` are never issued by {@link SlotAllocator.acquire}.
   * {@link SlotAllocator.acquireAt} can still claim them. Default 0.
   */
  reserved?: number;
  /** Which free slot {@link SlotAllocator.acquire} takes. Default `next-fit`. */
  policy?: SlotAllocationPolicy;
};

/**
 * Slot allocator over an occupancy bitmap.
 *
 * `acquire` takes the next eligible free slot and, for `next-fit`, moves the cursor past it. `release` leaves the
 * cursor alone, so a freed slot is only reissued once the cursor has swept round to it again. Reuse is spread over
 * every free slot instead of concentrating on the most recently freed one, which keeps a slot's 15-bit handle
 * generation from wrapping under create-then-destroy churn.
 *
 * Slots below `reserved`, and slots a reuse veto rejects, are not eligible. The veto is a caller predicate (there is
 * no clock here): return `true` to skip that slot for now. It is not part of captured state. A search may ask it
 * about the same slot more than once, and a slot is re-checked after it answers, so a veto that occupies the slot
 * it is asked about cannot make `acquire` issue that slot twice.
 *
 * Next-fit order depends only on the occupancy bitmap and the cursor, so capturing both is enough to replay it.
 * `lowest-free` ignores the cursor. `acquireAt` claims one exact slot and does not move the cursor.
 *
 * It also keeps a high-water mark, one past the highest slot occupied since the last {@link restore}, which
 * `EntityManager.inSlotOrder` walks up to. Every slot becomes occupied in {@link #take} or {@link restore}, and both
 * keep the mark; any future acquire path (such as taking a chosen slot) must also go through {@link #take}.
 */
export class SlotAllocator {
  /** Occupancy bitmap: 1 = occupied. */
  readonly #bits: BooleanArray;

  /** Backing words of {@link #bits}. */
  readonly #words: Uint32Array;

  readonly #size: number;

  readonly #reserved: number;

  readonly #policy: SlotAllocationPolicy;

  #occupiedCount: number;

  /** Occupied slots in `[0, reserved)`, so the eligible count without a veto needs no scan. */
  #reservedOccupied: number;

  /** Slot where the next next-fit acquisition starts searching (inclusive). Always in `[0, size)`. */
  #cursor: number;

  /** One past the highest slot occupied since the last {@link restore}. Releasing a slot does not lower it. */
  #highWater: number;
  /** The highest mark a {@link restore} has replaced. */
  #peak = 0;

  /** When non-null, `true` means `acquire` must skip that free slot. Not consulted by `acquireAt`. */
  #veto: ((slot: number) => boolean) | null = null;

  constructor(size: number, options?: SlotAllocatorOptions) {
    const reserved = options?.reserved ?? 0;
    // Read as unknown so a JavaScript caller can still be rejected.
    const policy: unknown = options?.policy ?? "next-fit";
    if (!Number.isInteger(reserved) || reserved < 0 || reserved > size) {
      throw new SpecError(`SlotAllocator reserved must be an integer from 0 to ${size}, got ${reserved}`);
    }
    if (policy !== "next-fit" && policy !== "lowest-free") {
      throw new SpecError(`SlotAllocator policy must be "next-fit" or "lowest-free", got ${String(policy)}`);
    }
    this.#bits = new BooleanArray(size);
    this.#words = this.#bits.buffer;
    this.#size = size;
    this.#reserved = reserved;
    this.#policy = policy;
    this.#occupiedCount = 0;
    this.#reservedOccupied = 0;
    this.#cursor = 0;
    this.#highWater = 0;
  }

  /** Number of slots managed. */
  get size(): number {
    return this.#size;
  }

  /** Number of occupied slots. */
  get occupiedCount(): number {
    return this.#occupiedCount;
  }

  /** Slot where the next next-fit acquisition starts searching (inclusive). */
  get cursor(): number {
    return this.#cursor;
  }

  /** Slots in `[0, reserved)` are never issued by {@link acquire}. */
  get reserved(): number {
    return this.#reserved;
  }

  /** Policy {@link acquire} uses. */
  get policy(): SlotAllocationPolicy {
    return this.#policy;
  }

  /**
   * One past the highest slot occupied since the last {@link restore}, or the mark that restore was given if that is
   * higher. Releasing the top slot does not lower it.
   */
  get highWater(): number {
    return this.#highWater;
  }

  /** The highest {@link highWater} so far: {@link restore} can lower that mark, never this one. */
  get peakHighWater(): number {
    return this.#highWater > this.#peak ? this.#highWater : this.#peak;
  }

  /**
   * Install a reuse veto, or `null` to clear it. `true` skips that slot in {@link acquire} until the predicate
   * changes its mind. {@link acquireAt} ignores it. The predicate is not stored in {@link restore}.
   */
  setReuseVeto(veto: ((slot: number) => boolean) | null): void {
    this.#veto = veto;
  }

  /**
   * Take the next eligible free slot.
   * @returns the acquired slot, or -1 when no eligible slot is free
   */
  acquire(): number {
    // Every slot past the reserved band is occupied: nothing is eligible, whatever the veto says.
    if (this.#occupiedCount - this.#reservedOccupied === this.#size - this.#reserved) return -1;
    // The default path is the original next-fit search: no reserved band and no veto to consult.
    if (this.#policy === "next-fit" && this.#reserved === 0 && this.#veto === null) {
      const bits = this.#bits;
      const cursor = this.#cursor;
      let slot = bits.nextFalsyIndex(cursor, this.#size);
      if (slot === -1) slot = bits.nextFalsyIndex(0, cursor);
      this.#take(slot);
      this.#cursor = slot + 1 === this.#size ? 0 : slot + 1;
      return slot;
    }
    const start = this.#policy === "lowest-free" ? this.#reserved : Math.max(this.#cursor, this.#reserved);
    const slot = this.#search(start);
    if (slot === -1) return -1;
    this.#take(slot);
    if (this.#policy === "next-fit") {
      const next = slot + 1;
      this.#cursor = next >= this.#size ? this.#reserved : next;
    }
    return slot;
  }

  /**
   * Occupy an exact free slot, including one in the reserved band. Does not move the cursor and does not consult
   * the reuse veto.
   * @returns `false` when `slot` is out of range or already occupied
   */
  acquireAt(slot: number): boolean {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.#size) return false;
    if (this.isOccupied(slot)) return false;
    this.#take(slot);
    return true;
  }

  /**
   * How many slots {@link acquire} could still issue.
   * Without a veto this is O(1): free slots past the reserved band. With one it asks the veto about every free slot.
   */
  acquirableCount(): number {
    return this.#countAcquirable(this.#size);
  }

  /**
   * Whether {@link acquire} could issue `count` slots now. Without a veto this is O(1); with one, the scan stops at
   * the `count`th eligible slot.
   */
  canAcquire(count: number): boolean {
    return this.#countAcquirable(count) >= count;
  }

  /** Eligible free slots, counting no further than `limit`. */
  #countAcquirable(limit: number): number {
    const free = this.#size - this.#reserved - (this.#occupiedCount - this.#reservedOccupied);
    if (this.#veto === null || free === 0) return free;
    let count = 0;
    let slot = this.#nextEligible(this.#reserved, this.#size);
    while (slot !== -1 && ++count < limit) {
      const next = slot + 1;
      if (next >= this.#size) break;
      slot = this.#nextEligible(next, this.#size);
    }
    return count;
  }

  /** Free an occupied slot. Releasing a free slot is a no-op. Does not move the cursor. */
  release(slot: number): void {
    const word = this.#words[slot >>> 5]!;
    const mask = 1 << (slot & 31);
    if ((word & mask) === 0) return;
    this.#words[slot >>> 5] = (word & ~mask) >>> 0;
    this.#occupiedCount--;
    if (slot < this.#reserved) this.#reservedOccupied--;
  }

  /** @returns whether `slot` is occupied. The caller guarantees `0 <= slot < size`. */
  isOccupied(slot: number): boolean {
    return ((this.#words[slot >>> 5]! >>> (slot & 31)) & 1) === 1;
  }

  /**
   * Mark a known-free in-range slot occupied and raise the high-water mark. The one place a single slot becomes
   * occupied, so every acquire path (next-fit, lowest-free, veto search, and {@link acquireAt}) raises the mark.
   */
  #take(slot: number): void {
    this.#words[slot >>> 5] = (this.#words[slot >>> 5]! | (1 << (slot & 31))) >>> 0;
    this.#occupiedCount++;
    if (slot < this.#reserved) this.#reservedOccupied++;
    if (slot >= this.#highWater) this.#highWater = slot + 1;
  }

  /** First eligible free slot at or after `start`, wrapping to the reserved band when `start` is past it. */
  #search(start: number): number {
    const reserved = this.#reserved;
    const from = start < reserved ? reserved : start;
    const slot = this.#nextEligible(from, this.#size);
    if (slot !== -1) return slot;
    if (from > reserved) return this.#nextEligible(reserved, from);
    return -1;
  }

  /**
   * First free slot in `[from, until)` that the veto does not reject, or -1.
   * The slot is re-checked after the veto answers, so one the veto occupied is skipped rather than issued twice.
   */
  #nextEligible(from: number, until: number): number {
    const veto = this.#veto;
    let slot = this.#bits.nextFalsyIndex(from, until);
    if (veto === null) return slot;
    while (slot !== -1 && (veto(slot) || this.isOccupied(slot))) {
      const next = slot + 1;
      if (next >= until) return -1;
      slot = this.#bits.nextFalsyIndex(next, until);
    }
    return slot;
  }

  /** Occupied slots in `[0, end)`, by popcount over the bitmap words. */
  #countOccupiedBelow(end: number): number {
    const words = this.#words;
    const whole = end >>> 5;
    let count = 0;
    for (let i = 0; i <= whole && i < words.length; i++) {
      let bits = words[i]!;
      if (i === whole) {
        const tail = end & 31;
        if (tail === 0) break;
        bits &= (1 << tail) - 1;
      }
      bits -= (bits >>> 1) & 0x55555555;
      bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
      count += Math.imul((bits + (bits >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
    }
    return count;
  }

  /** Occupied slots in `[0, reserved)`. Kept as a running count; {@link restore} recounts it. */
  get reservedOccupiedCount(): number {
    return this.#reservedOccupied;
  }

  /**
   * Write occupied slots in `[startSlot, endSlot)` into `out` in ascending order.
   * @returns the number of slots written
   */
  occupiedIndicesInto(out: Uint32Array, startSlot: number = 0, endSlot: number = this.#size): number {
    const start = Math.max(startSlot, 0);
    const end = Math.min(endSlot, this.#size);
    if (start >= end) return 0;
    return this.#bits.truthyIndicesInto(out, start, end);
  }

  /** Live occupancy bitmap words (1 = occupied); callers must not write through this view. */
  get words(): Uint32Array {
    return this.#words;
  }

  /** @returns a copy of the occupancy bitmap words */
  toUint32Array(): Uint32Array {
    return this.#words.slice();
  }

  /**
   * Replace occupancy and cursor in place.
   * An out-of-range cursor (including the legacy `-1` for a full pool) restarts the search at slot 0.
   * The high-water mark becomes `highWater` or one past the highest occupied slot, whichever is higher.
   */
  restore(occupancy: ArrayLike<number>, cursor: number, highWater: number = 0): void {
    const words = this.#words;
    for (let i = 0; i < words.length; i++) words[i] = (occupancy[i] ?? 0) >>> 0;
    words[words.length - 1] = (words[words.length - 1]! & this.#bits.lastChunkMask) >>> 0;
    this.#occupiedCount = this.#bits.getCount(true);
    this.#reservedOccupied = this.#countOccupiedBelow(this.#reserved);
    this.#cursor = Number.isInteger(cursor) && cursor >= 0 && cursor < this.#size ? cursor : 0;
    this.#peak = this.peakHighWater;
    let mark = Number.isInteger(highWater) && highWater > 0 ? Math.min(highWater, this.#size) : 0;
    for (let i = words.length - 1; i >= 0; i--) {
      const word = words[i]!;
      if (word === 0) continue;
      const top = (i << 5) + (32 - Math.clz32(word));
      if (top > mark) mark = top;
      break;
    }
    this.#highWater = mark;
  }
}
