import { ArgumentError, EntityNotFoundError, formatEntityNotActive, SpecError, WorldStateError } from "@/errors.ts";
import {
  asSlotIndex,
  createEntityArray,
  type Entity,
  ENTITY_GEN_MASK,
  entityGeneration,
  entityIndex,
  isEntityInRange,
  MAX_WORLD_CAPACITY,
  packEntity,
  type SlotIndex,
} from "@/entity/entity.ts";
import { EntityIteratorPool, SlotOrderIteratorPool } from "@/entity/pooled-entity-iterator.ts";
import { type SlotAllocationPolicy, SlotAllocator, type SlotAllocatorOptions } from "@/entity/slot-allocator.ts";
import { isUint32 } from "@/utils.ts";

/** An EntityManager is responsible for creating and destroying entities */
export class EntityManager {
  /** The maximum capacity of any EntityManager */
  static readonly MAX_CAPACITY = MAX_WORLD_CAPACITY;

  /** Raw slot occupancy and next-fit allocation cursor */
  readonly #slots: SlotAllocator;

  /** Per-slot generation counters */
  readonly #generation: Uint32Array;

  /** Unmasked allocation generation; retained across rollback (handles wrap at 15 bits). */
  readonly #nextGeneration: Uint32Array;

  /** Scratch storage for occupied slot indices before packing (allocated by {@link getActive}, grown on demand) */
  #activeSlots: Uint32Array | undefined;

  /** Per-call active entity iterators; each owns its packed handle buffer, grown on demand and kept for reuse. */
  readonly #activeIterators = new EntityIteratorPool(true);

  /** Per-call live walks of `[0, highWater)` in slot order. The callbacks are allocated once. */
  readonly #slotOrder: SlotOrderIteratorPool;

  readonly #capacity: number;

  /** Create listeners, or `null` when there are none. Replaced, never edited, so a running dispatch keeps its list. */
  #createListeners: readonly ((slot: number) => void)[] | null = null;

  /** The caller's reuse veto, or `null`. The allocator calls {@link #guardedVeto}, which wraps it. */
  #veto: ((slot: number) => boolean) | null = null;

  /** How many veto calls are running; while non-zero, create, destroy and restore throw. */
  #vetoDepth = 0;

  /** Runs {@link #veto} with the reentrancy guard raised. Built once, so installing a veto allocates nothing per call. */
  readonly #guardedVeto = (slot: number): boolean => {
    this.#vetoDepth++;
    try {
      return this.#veto!(slot);
    } finally {
      this.#vetoDepth--;
    }
  };

  /**
   * Create a new EntityManager
   * @param capacity - The maximum number of entities allowed in the pool (inclusive)
   * @throws {SpecError} - If the capacity is not a positive integer no greater than {@link EntityManager.MAX_CAPACITY}
   */
  constructor(capacity: number, options?: SlotAllocatorOptions) {
    if (isUint32(capacity) === false) {
      throw new SpecError("EntityManager capacity must be a number (uint32)");
    }
    if (capacity <= 0 || capacity > EntityManager.MAX_CAPACITY) {
      throw new SpecError(
        `EntityManager capacity must be a positive integer, above 0 and below ${EntityManager.MAX_CAPACITY}`,
      );
    }
    this.#capacity = capacity;
    this.#slots = new SlotAllocator(capacity, options);
    this.#generation = new Uint32Array(capacity);
    this.#nextGeneration = new Uint32Array(capacity);
    this.#slotOrder = new SlotOrderIteratorPool(
      this.#slots.words,
      (slot) => this.packSlot(slot),
      () => this.#slots.highWater,
    );
  }

  /** @returns the maximum number of entities allowed in the pool (inclusive) */
  get capacity(): number {
    return this.#capacity;
  }

  /** Generation currently stored for a raw slot (masked on compare). */
  generationAt(slot: number): number {
    return this.#generation[slot]! & ENTITY_GEN_MASK;
  }

  /** Pack a live slot into an {@link Entity} handle. */
  packSlot(slot: number): Entity {
    return packEntity(slot, this.#generation[slot]!);
  }

  /**
   * Create a new entity.
   * The allocator policy chooses the slot (default next-fit; see {@link SlotAllocator}). Reserved slots and slots a
   * reuse veto rejects are skipped. Next-fit reissues a freed slot only after it has swept past every other eligible
   * slot, so handle generations wrap only after about 32,768 x (eligible free slots) creations. Callers that need one
   * slot call this and treat `undefined` as full, rather than counting first ({@link getAvailableCount} is O(capacity)
   * with a veto).
   * @returns The new packed {@link Entity}, or `undefined` if no eligible slot is free
   * @throws {WorldStateError} - If called from inside the reuse veto
   */
  create(): Entity | undefined {
    if (this.#vetoDepth !== 0) throw this.#reentrantVetoError();
    const slot = this.#slots.acquire();
    if (slot === -1) {
      return undefined;
    }
    return this.#finishAcquire(slot);
  }

  /**
   * Occupy an exact free slot, including a reserved one. Does not move the next-fit cursor and ignores the reuse veto.
   * @param slot - Raw slot index in `[0, capacity)`
   * @returns The new packed {@link Entity}
   * @throws {ArgumentError} - If `slot` is out of range or already live
   */
  createAt(slot: number): Entity {
    if (this.#vetoDepth !== 0) throw this.#reentrantVetoError();
    const reason = this.#unclaimable(slot);
    if (reason !== null) throw new ArgumentError(reason);
    this.#slots.acquireAt(slot);
    return this.#finishAcquire(slot);
  }

  /**
   * Why {@link createAt} would reject `slot`, or `null` when it is a free in-range slot.
   * Callers that stage other work first use this so a rejected slot does not stage that work.
   */
  unclaimable(slot: number): string | null {
    return this.#unclaimable(slot);
  }

  /**
   * Install a reuse veto, or `null` to clear it. `true` makes {@link create} skip that slot. {@link createAt} ignores
   * it. The predicate is not part of rollback or save state; a caller that wants a delay owns the clock.
   * It must not change the world: create, createAt, destroy, restore and setReuseVeto throw a
   * {@link WorldStateError} while it runs (see {@link assertNotInReuseVeto}).
   */
  setReuseVeto(veto: ((slot: number) => boolean) | null): void {
    if (this.#vetoDepth !== 0) throw this.#reentrantVetoError();
    this.#veto = veto;
    this.#slots.setReuseVeto(veto === null ? null : this.#guardedVeto);
  }

  /**
   * Call `listener` with the slot of every entity {@link create} or {@link createAt} issues, before anything is added
   * to it: the place to initialize per-slot data kept outside components. Rollback and world load revive slots
   * without calling it, since they restore entities rather than create them. A listener must not change the world (the
   * reuse veto's rule). One that throws releases the slot again, and the create throws.
   * @returns A function that removes this registration
   * @throws {ArgumentError} - If `listener` is not a function
   * @throws {WorldStateError} - If called from inside the reuse veto or a create listener
   */
  onCreate(listener: (slot: number) => void): () => void {
    if (this.#vetoDepth !== 0) throw this.#reentrantVetoError();
    if (typeof listener !== "function") throw new ArgumentError("A create listener must be a function.");
    this.#createListeners = [...(this.#createListeners ?? []), listener];
    let registered = true;
    return () => {
      const listeners = this.#createListeners;
      if (!registered || listeners === null) return;
      registered = false;
      const index = listeners.indexOf(listener);
      this.#createListeners = listeners.length === 1 ? null : listeners.toSpliced(index, 1);
    };
  }

  /**
   * Throw when called from inside the reuse veto. Every world mutation entry point calls this first, so a veto that
   * tries to change the world fails before anything is staged.
   * @throws {WorldStateError} - While the reuse veto is running
   */
  assertNotInReuseVeto(): void {
    if (this.#vetoDepth !== 0) throw this.#reentrantVetoError();
  }

  #reentrantVetoError(): Error {
    return new WorldStateError(
      "A create listener or the reuse veto must not change the world: it runs inside entity allocation, so it cannot " +
        "create, destroy or restore entities, add or remove components, or replace the veto.",
    );
  }

  /** Policy {@link create} uses. */
  get slotPolicy(): SlotAllocationPolicy {
    return this.#slots.policy;
  }

  /** Slots in `[0, reservedSlots)` are only issued by {@link createAt}. */
  get reservedSlots(): number {
    return this.#slots.reserved;
  }

  #unclaimable(slot: number): string | null {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.#capacity) {
      return `Slot ${slot} is outside 0..${this.#capacity - 1}.`;
    }
    if (this.#slots.isOccupied(slot)) return `Slot ${slot} is already live.`;
    return null;
  }

  #finishAcquire(slot: number): Entity {
    const generation = this.#nextGeneration[slot]!;
    this.#generation[slot] = generation;
    this.#nextGeneration[slot] = (generation + 1) >>> 0;
    if (this.#createListeners !== null) this.#notifyCreate(slot, this.#createListeners);
    return packEntity(slot, generation);
  }

  /** Run the create listeners under the veto's guard. A throw leaves the slot free. */
  #notifyCreate(slot: number, listeners: readonly ((slot: number) => void)[]): void {
    this.#vetoDepth++;
    try {
      for (let i = 0; i < listeners.length; i++) listeners[i]!(slot);
    } catch (error) {
      this.#slots.release(slot);
      this.#generation[slot] = this.#nextGeneration[slot]!;
      throw error;
    } finally {
      this.#vetoDepth--;
    }
  }

  /**
   * Destroy an entity
   * @param entity - The packed entity handle to destroy
   * @throws {EntityNotFoundError} - If the entity is not alive
   */
  destroy(entity: Entity): void {
    if (this.#vetoDepth !== 0) throw this.#reentrantVetoError();
    if (this.isActive(entity) === false) {
      throw new EntityNotFoundError(formatEntityNotActive(entity));
    }
    const slot = entityIndex(entity);
    this.#slots.release(slot);
    // Generation is stored unmasked but compared via ENTITY_GEN_MASK on pack/isActive.
    this.#generation[slot] = this.#nextGeneration[slot]!;
  }

  /**
   * @returns a pooled per-call iterator over a snapshot of the active packed entities taken now; nested calls each
   * get their own cursor and buffer
   * @param startSlot - Inclusive raw slot lower bound (default 0)
   * @param endSlot - Exclusive raw slot upper bound (default capacity)
   * @throws {ArgumentError} - If either bound is not an integer
   */
  getActive(
    startSlot: SlotIndex = asSlotIndex(0),
    endSlot: SlotIndex = asSlotIndex(this.#capacity),
  ): IterableIterator<Entity> {
    if (!Number.isInteger(startSlot) || !Number.isInteger(endSlot)) {
      throw new ArgumentError(`Active entity bounds must be integer slot indices (got ${startSlot}, ${endSlot}).`);
    }
    // Buffers are sized to the live population (an upper bound on any range), doubling up to capacity.
    const occupied = this.#slots.occupiedCount;
    let slots = this.#activeSlots;
    if (slots === undefined || slots.length < occupied) {
      slots = new Uint32Array(this.#growActiveLength(slots?.length ?? 0, occupied));
      this.#activeSlots = slots;
    }
    const iterator = this.#activeIterators.acquire();
    let entities = iterator.indices;
    if (entities.length < occupied) {
      entities = createEntityArray(this.#growActiveLength(entities.length, occupied));
    }
    const count = this.#slots.occupiedIndicesInto(slots, startSlot, endSlot);
    for (let i = 0; i < count; i++) {
      const slot = slots[i]!;
      entities[i] = packEntity(slot, this.#generation[slot]!);
    }
    return iterator.open(entities, count);
  }

  /**
   * One past the highest slot issued since the last restore. Destroying the top entity does not lower it.
   * A loaded save sets it to one past the highest live slot, so a trailing hole is not preserved.
   */
  get highWater(): number {
    return this.#slots.highWater;
  }

  /** The highest {@link highWater} this world has had. Rollback and load never lower it. */
  get peakHighWater(): number {
    return this.#slots.peakHighWater;
  }

  /**
   * Live entities in ascending slot order, from 0 up to {@link highWater}.
   * Holes are skipped. The cursor reads occupancy and the high-water mark on each step, so destroying an entity the
   * cursor has not reached drops it, and creating one at or above the cursor includes it. Creating one behind the
   * cursor does not rewind. This does not pack a slot list. Nested calls each get a cursor.
   */
  inSlotOrder(): IterableIterator<Entity> {
    return this.#slotOrder.open();
  }

  /** Next length for a {@link getActive} buffer of `length` that must hold `needed` entries. */
  #growActiveLength(length: number, needed: number): number {
    return Math.min(this.#capacity, Math.max(needed, length * 2, 8));
  }

  /** @returns the number of active entities */
  getActiveCount(): number {
    return this.#slots.occupiedCount;
  }

  /**
   * @returns how many entities {@link create} can still issue. Reserved slots and vetoed slots are excluded.
   * With neither, this is `capacity - occupied`.
   */
  getAvailableCount(): number {
    return this.#slots.acquirableCount();
  }

  /**
   * Whether {@link create} could issue `count` entities now. O(1) without a veto; with one, it stops scanning at the
   * `count`th eligible slot instead of counting every free slot.
   */
  hasAvailable(count: number): boolean {
    return this.#slots.canAcquire(count);
  }

  /** Occupied slots in the reserved band (a running count). @internal */
  get reservedOccupiedCount(): number {
    return this.#slots.reservedOccupiedCount;
  }

  /**
   * Check if an entity exists (live slot and matching generation)
   * @param entity - The packed entity handle to check
   * @returns `true` if the entity exists, `false` otherwise
   */
  isActive(entity: Entity): boolean {
    if (!isEntityInRange(entity, this.#capacity)) return false;
    const slot = entityIndex(entity);
    if (!this.#slots.isOccupied(slot)) return false;
    return this.generationAt(slot) === entityGeneration(entity);
  }

  /** Allocation cursor: the slot where the next acquisition starts searching. @internal */
  get allocationCursor(): number {
    return this.#slots.cursor;
  }

  /** Live occupancy bitmap words; read-only by contract. @internal */
  get occupancyWords(): Uint32Array {
    return this.#slots.words;
  }

  /** Live per-slot generations (unmasked); read-only by contract. @internal */
  get generations(): Uint32Array {
    return this.#generation;
  }

  /** Live per-slot next allocation generations (unmasked); read-only by contract. @internal */
  get nextGenerations(): Uint32Array {
    return this.#nextGeneration;
  }

  /**
   * Replace identity state with a validated world save.
   * Free slots always hold their next generation, so only live slots need a separate generation.
   * @param occupancy - Occupancy bitmap words
   * @param cursor - Allocation cursor
   * @param nextGeneration - Next allocation generation of every slot
   * @param liveGeneration - Generations of occupied slots, in ascending slot order
   * @internal
   */
  restoreSaved(
    occupancy: Uint32Array,
    cursor: number,
    nextGeneration: Uint32Array,
    liveGeneration: Uint32Array,
  ): void {
    if (this.#vetoDepth !== 0) throw this.#reentrantVetoError();
    // A load drops a trailing hole: the mark is recomputed from the highest live slot.
    this.#slots.restore(occupancy, cursor);
    this.#nextGeneration.set(nextGeneration);
    const generation = this.#generation;
    generation.set(nextGeneration);
    let count = 0;
    for (let word = 0; word < occupancy.length; word++) {
      let bits = occupancy[word]!;
      while (bits !== 0) {
        const slot = (word << 5) + (31 - Math.clz32(bits & -bits));
        generation[slot] = liveGeneration[count++]!;
        bits &= bits - 1;
      }
    }
  }

  /**
   * Capture reversible identity state: occupancy, the pool's allocation cursor, and the generations of live slots.
   * Free slots need no generation: restore retires them at their (monotonic) next generation.
   */
  captureState(): EntityManagerState {
    const occupancy = this.#slots.toUint32Array();
    const generation = new Uint32Array(this.#slots.occupiedCount);
    let count = 0;
    for (let word = 0; word < occupancy.length; word++) {
      let bits = occupancy[word]!;
      while (bits !== 0) {
        const slot = (word << 5) + (31 - Math.clz32(bits & -bits));
        generation[count++] = this.#generation[slot]!;
        bits &= bits - 1;
      }
    }
    return { occupancy, cursor: this.#slots.cursor, generation, highWater: this.#slots.highWater };
  }

  /**
   * Restore state from {@link captureState} without reissuing speculative handles.
   * Allocation order after restore matches a manager that never left the captured state.
   */
  restoreState(state: EntityManagerState): void {
    if (this.#vetoDepth !== 0) throw this.#reentrantVetoError();
    this.#slots.restore(state.occupancy, state.cursor, state.highWater);
    // Handles issued after capture stay retired: generations only move forward, so every slot that was free at
    // capture is parked at its next generation, and only slots live at capture take their captured generation.
    const generation = this.#generation;
    const nextGeneration = this.#nextGeneration;
    generation.set(nextGeneration);
    const occupancy = state.occupancy;
    const captured = state.generation;
    let count = 0;
    for (let word = 0; word < occupancy.length; word++) {
      let bits = occupancy[word]!;
      while (bits !== 0) {
        const slot = (word << 5) + (31 - Math.clz32(bits & -bits));
        const gen = captured[count++]!;
        generation[slot] = gen;
        if (nextGeneration[slot]! < gen + 1) nextGeneration[slot] = gen + 1;
        bits &= bits - 1;
      }
    }
  }
}

/** Reversible {@link EntityManager} state captured for rollback. */
export type EntityManagerState = {
  readonly occupancy: Uint32Array;
  readonly cursor: number;
  /** Generations of slots occupied at capture, in ascending slot order. */
  readonly generation: Uint32Array;
  /** {@link EntityManager.highWater} at capture. Trailing holes are kept; restore will not drop below a live slot. */
  readonly highWater: number;
};
