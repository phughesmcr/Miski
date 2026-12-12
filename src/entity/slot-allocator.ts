import { BooleanArray } from "@phughesmcr/booleanarray";

/**
 * Next-fit slot allocator over an occupancy bitmap.
 *
 * `acquire` takes the first free slot at or after a rotating cursor, then moves the cursor past it. `release` leaves
 * the cursor alone, so a freed slot is only reissued once the cursor has swept round to it again. Reuse is spread over
 * every free slot instead of concentrating on the most recently freed one, which keeps a slot's 15-bit handle
 * generation from wrapping under create-then-destroy churn.
 *
 * Allocation order depends only on the occupancy bitmap and the cursor, so capturing both is enough to replay it.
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

  #occupiedCount: number;

  /** Slot where the next acquisition starts searching (inclusive). Always in `[0, size)`. */
  #cursor: number;

  /** One past the highest slot occupied since the last {@link restore}. Releasing a slot does not lower it. */
  #highWater: number;

  constructor(size: number) {
    this.#bits = new BooleanArray(size);
    this.#words = this.#bits.buffer;
    this.#size = size;
    this.#occupiedCount = 0;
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

  /** Slot where the next acquisition starts searching (inclusive). */
  get cursor(): number {
    return this.#cursor;
  }

  /**
   * One past the highest slot occupied since the last {@link restore}, or the mark that restore was given if that is
   * higher. Releasing the top slot does not lower it.
   */
  get highWater(): number {
    return this.#highWater;
  }

  /** @returns the acquired slot, or -1 when every slot is occupied */
  acquire(): number {
    if (this.#occupiedCount === this.#size) return -1;
    const bits = this.#bits;
    const cursor = this.#cursor;
    let slot = bits.nextFalsyIndex(cursor, this.#size);
    if (slot === -1) slot = bits.nextFalsyIndex(0, cursor);
    this.#take(slot);
    this.#cursor = slot + 1 === this.#size ? 0 : slot + 1;
    return slot;
  }

  /** Mark a free slot occupied and raise the high-water mark. The one place a single slot becomes occupied. */
  #take(slot: number): void {
    this.#words[slot >>> 5] = (this.#words[slot >>> 5]! | (1 << (slot & 31))) >>> 0;
    this.#occupiedCount++;
    if (slot >= this.#highWater) this.#highWater = slot + 1;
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
    this.#cursor = Number.isInteger(cursor) && cursor >= 0 && cursor < this.#size ? cursor : 0;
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
