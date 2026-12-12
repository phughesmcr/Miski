import type { Entity, EntityArray, PackSlot } from "@/entity/entity.ts";

const EMPTY_INDICES = new Uint32Array(0);

/**
 * A per-call cursor over a dense list of packed entity handles, handed out by an {@link EntityIteratorPool}.
 *
 * Every call that returns one gets its own cursor, so nested loops over the same list stay independent. The
 * iterator returns itself to its pool when it is exhausted or closed early (`break` calls {@link return}); one
 * abandoned mid-way is simply garbage collected. Do not keep calling {@link next} after it reported `done`: by
 * then it may be serving another caller.
 */
export class PooledEntityIterator implements IterableIterator<Entity> {
  /** Packed entity handles; only entries before {@link count} are read. */
  indices: Uint32Array = EMPTY_INDICES;
  /** Number of valid leading entries in {@link indices}. */
  count: number = 0;
  #cursor: number = 0;
  #inUse: boolean = false;
  readonly #pool: EntityIteratorPool;
  readonly #result: IteratorResult<Entity> = { value: undefined as unknown as Entity, done: false };

  constructor(pool: EntityIteratorPool) {
    this.#pool = pool;
  }

  /** Start a new pass over the first `count` handles of `indices`. */
  open(indices: Uint32Array, count: number): this {
    this.indices = indices;
    this.count = count;
    this.#cursor = 0;
    this.#inUse = true;
    return this;
  }

  next(): IteratorResult<Entity> {
    const result = this.#result;
    if (this.#cursor < this.count) {
      result.value = this.indices[this.#cursor++]! as Entity;
      result.done = false;
      return result;
    }
    return this.#finish();
  }

  return(): IteratorResult<Entity> {
    return this.#finish();
  }

  [Symbol.iterator](): IterableIterator<Entity> {
    return this;
  }

  #finish(): IteratorResult<Entity> {
    const result = this.#result;
    result.value = undefined as unknown as Entity;
    result.done = true;
    this.count = 0;
    this.#cursor = 0;
    if (this.#inUse) {
      this.#inUse = false;
      this.#pool.release(this);
    }
    return result;
  }
}

/**
 * Stack of idle {@link PooledEntityIterator}s. Warm passes reuse them; a new one is made only when every pooled
 * iterator is in use (nested loops) or one was abandoned without finishing.
 */
export class EntityIteratorPool {
  readonly #idle: PooledEntityIterator[] = [];
  #idleCount = 0;
  /** Keep each iterator's {@link PooledEntityIterator.indices} across releases (it owns that buffer). */
  readonly #ownsBuffers: boolean;

  /**
   * @param ownsBuffers - `true` when each iterator owns its handle buffer and should keep it for reuse; `false`
   * (default) when iterators borrow someone else's buffer, which is dropped on release
   */
  constructor(ownsBuffers: boolean = false) {
    this.#ownsBuffers = ownsBuffers;
  }

  /** Take an idle iterator, or make one. Call {@link PooledEntityIterator.open} on it before handing it out. */
  acquire(): PooledEntityIterator {
    return this.#idleCount > 0 ? this.#idle[--this.#idleCount]! : new PooledEntityIterator(this);
  }

  /** Return a finished iterator to the pool. */
  release(iterator: PooledEntityIterator): void {
    if (!this.#ownsBuffers) iterator.indices = EMPTY_INDICES;
    this.#idle[this.#idleCount++] = iterator;
  }
}

/** A dense slot list that a {@link PooledSlotPackIterator} reads live, so it follows the list when it is reallocated. */
export type SlotListSource = {
  /** Slots in iteration order; only entries before the iterator's count are read. */
  readonly list: EntityArray;
};

const EMPTY_SLOT_SOURCE: SlotListSource = { list: new Uint8Array(0) };

/**
 * A per-call cursor over a dense slot list, packing each slot into an entity handle as it goes. Handed out by a
 * {@link SlotPackIteratorPool}; the same rules as {@link PooledEntityIterator} apply.
 *
 * It reads `source.list` on every step rather than keeping the array it opened with, so a list that grows (and is
 * reallocated) mid-loop is still read where it now lives. The count is fixed when the pass opens.
 */
export class PooledSlotPackIterator implements IterableIterator<Entity> {
  #source: SlotListSource = EMPTY_SLOT_SOURCE;
  #count: number = 0;
  #cursor: number = 0;
  #inUse: boolean = false;
  readonly #pool: SlotPackIteratorPool;
  readonly #packSlot: PackSlot;
  readonly #result: IteratorResult<Entity> = { value: undefined as unknown as Entity, done: false };

  constructor(pool: SlotPackIteratorPool, packSlot: PackSlot) {
    this.#pool = pool;
    this.#packSlot = packSlot;
  }

  /** Start a new pass over the first `count` slots of `source.list`. */
  open(source: SlotListSource, count: number): this {
    this.#source = source;
    this.#count = count;
    this.#cursor = 0;
    this.#inUse = true;
    return this;
  }

  next(): IteratorResult<Entity> {
    const result = this.#result;
    if (this.#cursor < this.#count) {
      result.value = this.#packSlot(this.#source.list[this.#cursor++]!);
      result.done = false;
      return result;
    }
    return this.#finish();
  }

  return(): IteratorResult<Entity> {
    return this.#finish();
  }

  [Symbol.iterator](): IterableIterator<Entity> {
    return this;
  }

  #finish(): IteratorResult<Entity> {
    const result = this.#result;
    result.value = undefined as unknown as Entity;
    result.done = true;
    this.#count = 0;
    this.#cursor = 0;
    if (this.#inUse) {
      this.#inUse = false;
      this.#source = EMPTY_SLOT_SOURCE;
      this.#pool.release(this);
    }
    return result;
  }
}

/** Stack of idle {@link PooledSlotPackIterator}s that share one slot packer; see {@link EntityIteratorPool}. */
export class SlotPackIteratorPool {
  readonly #idle: PooledSlotPackIterator[] = [];
  #idleCount = 0;
  readonly #packSlot: PackSlot;

  /** @param packSlot - Packs a live slot into an entity handle */
  constructor(packSlot: PackSlot) {
    this.#packSlot = packSlot;
  }

  /** Take an idle iterator, or make one, and open it over the first `count` slots of `source.list`. */
  open(source: SlotListSource, count: number): PooledSlotPackIterator {
    const iterator = this.#idleCount > 0 ?
      this.#idle[--this.#idleCount]! :
      new PooledSlotPackIterator(this, this.#packSlot);
    return iterator.open(source, count);
  }

  /** Return a finished iterator to the pool. */
  release(iterator: PooledSlotPackIterator): void {
    this.#idle[this.#idleCount++] = iterator;
  }
}

/**
 * A per-call cursor that walks raw slots in ascending order up to a live high-water mark.
 *
 * It does not copy the live set, so a slot freed before the cursor reaches it is skipped and a slot claimed ahead of
 * the cursor is visited. A slot claimed behind the cursor is not. Nested calls each get their own cursor. The same
 * reuse rules as {@link PooledEntityIterator} apply. It reads the live occupancy words a word at a time, so a run of
 * 32 free slots costs one read.
 */
export class SlotOrderIterator implements IterableIterator<Entity> {
  #slot = 0;
  #inUse = false;
  readonly #pool: SlotOrderIteratorPool;
  readonly #words: Uint32Array;
  readonly #pack: PackSlot;
  readonly #limit: () => number;
  readonly #result: IteratorResult<Entity> = { value: undefined as unknown as Entity, done: false };

  constructor(
    pool: SlotOrderIteratorPool,
    words: Uint32Array,
    pack: PackSlot,
    limit: () => number,
  ) {
    this.#pool = pool;
    this.#words = words;
    this.#pack = pack;
    this.#limit = limit;
  }

  /** Start a pass at slot 0. The limit is read on every step. */
  open(): this {
    this.#slot = 0;
    this.#inUse = true;
    return this;
  }

  next(): IteratorResult<Entity> {
    const words = this.#words;
    // Nothing can change occupancy or the mark inside this call, so the limit is read once per step.
    const end = this.#limit();
    let slot = this.#slot;
    while (slot < end) {
      const bits = words[slot >>> 5]! >>> (slot & 31);
      if (bits === 0) {
        slot = (slot | 31) + 1;
        continue;
      }
      slot += 31 - Math.clz32(bits & -bits);
      if (slot >= end) break;
      this.#slot = slot + 1;
      const result = this.#result;
      result.value = this.#pack(slot);
      result.done = false;
      return result;
    }
    this.#slot = end;
    return this.#finish();
  }

  return(): IteratorResult<Entity> {
    return this.#finish();
  }

  [Symbol.iterator](): IterableIterator<Entity> {
    return this;
  }

  #finish(): IteratorResult<Entity> {
    const result = this.#result;
    result.value = undefined as unknown as Entity;
    result.done = true;
    this.#slot = 0;
    if (this.#inUse) {
      this.#inUse = false;
      this.#pool.release(this);
    }
    return result;
  }
}

/** Stack of idle {@link SlotOrderIterator}s. The occupancy words, packer and limit are shared and allocated once. */
export class SlotOrderIteratorPool {
  readonly #idle: SlotOrderIterator[] = [];
  #idleCount = 0;
  readonly #words: Uint32Array;
  readonly #pack: PackSlot;
  readonly #limit: () => number;

  /** @param words - The live occupancy words (1 = occupied), written in place by the allocator and read here */
  constructor(words: Uint32Array, pack: PackSlot, limit: () => number) {
    this.#words = words;
    this.#pack = pack;
    this.#limit = limit;
  }

  /** Take an idle iterator, or make one, and start it at slot 0. */
  open(): SlotOrderIterator {
    const iterator = this.#idleCount > 0 ? this.#idle[--this.#idleCount]! : new SlotOrderIterator(
      this,
      this.#words,
      this.#pack,
      this.#limit,
    );
    return iterator.open();
  }

  /** Return a finished iterator to the pool. */
  release(iterator: SlotOrderIterator): void {
    this.#idle[this.#idleCount++] = iterator;
  }
}
