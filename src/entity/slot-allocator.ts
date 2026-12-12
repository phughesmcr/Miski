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
 * no clock here): return `true` to skip that slot for now. It is not part of captured state.
 *
 * Next-fit order depends only on the occupancy bitmap and the cursor, so capturing both is enough to replay it.
 * `lowest-free` ignores the cursor. `acquireAt` claims one exact slot and does not move the cursor.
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

  /** Slot where the next next-fit acquisition starts searching (inclusive). Always in `[0, size)`. */
  #cursor: number;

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
    this.#cursor = 0;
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
    if (this.#occupiedCount === this.#size) return -1;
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
   * With no reserved band and no veto this is `size - occupied`. Otherwise it counts eligible free slots.
   */
  acquirableCount(): number {
    if (this.#reserved === 0 && this.#veto === null) return this.#size - this.#occupiedCount;
    let count = 0;
    let slot = this.#nextEligible(this.#reserved, this.#size);
    while (slot !== -1) {
      count++;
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
  }

  /** @returns whether `slot` is occupied. The caller guarantees `0 <= slot < size`. */
  isOccupied(slot: number): boolean {
    return ((this.#words[slot >>> 5]! >>> (slot & 31)) & 1) === 1;
  }

  /** Mark a known-free in-range slot occupied. */
  #take(slot: number): void {
    this.#words[slot >>> 5] = (this.#words[slot >>> 5]! | (1 << (slot & 31))) >>> 0;
    this.#occupiedCount++;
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

  /** First free slot in `[from, until)` that the veto does not reject, or -1. */
  #nextEligible(from: number, until: number): number {
    const veto = this.#veto;
    let slot = this.#bits.nextFalsyIndex(from, until);
    if (veto === null) return slot;
    while (slot !== -1 && veto(slot)) {
      const next = slot + 1;
      if (next >= until) return -1;
      slot = this.#bits.nextFalsyIndex(next, until);
    }
    return slot;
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
   */
  restore(occupancy: ArrayLike<number>, cursor: number): void {
    const words = this.#words;
    for (let i = 0; i < words.length; i++) words[i] = (occupancy[i] ?? 0) >>> 0;
    words[words.length - 1] = (words[words.length - 1]! & this.#bits.lastChunkMask) >>> 0;
    this.#occupiedCount = this.#bits.getCount(true);
    this.#cursor = Number.isInteger(cursor) && cursor >= 0 && cursor < this.#size ? cursor : 0;
  }
}
