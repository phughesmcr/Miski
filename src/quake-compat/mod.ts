/**
 * A flat word block for a bytecode VM: one row-major buffer for every edict.
 *
 * Cell `slot * words + ofs` is one word. {@link WordBlock.ints} and {@link WordBlock.floats} alias those
 * bytes. A vec3 is three adjacent words in the row, not a view object per slot and not a separate column.
 * This is not a Miski component. Core does not import this module. It does not parse QuakeC or speak the
 * Quake protocol.
 *
 * A reuse delay is `entities.setReuseVeto`. This module has no clock. The entity API has no create or
 * destroy listener, so call {@link WordBlock.clearSlot} when a slot is created and when it is destroyed.
 *
 * Pass {@link WordBlock.ints} to `SnapshotRing` to capture the block. The ring copies that view and
 * restores cells that differ. A raw buffer has no component owner, so the ring does not mark a slot
 * changed; {@link WordBlock.diffInto} sees the restored words.
 */

import { ArgumentError, collectDirtyCells, SpecError, World } from "@phughesmcr/miski";
import { SharedPartitionedBuffer } from "@phughesmcr/partitionedbuffer";

/**
 * What {@link createWordBlock} reads from a world: how many slots exist, and how far
 * {@link WordBlock.diffInto} scans. A `World` satisfies this.
 */
export type WordBlockHost = {
  readonly entities: {
    readonly capacity: number;
    readonly highWater: number;
  };
};

/** Options for {@link createWordBlock}. */
export type WordBlockOptions = {
  /** Words in one entity. The row stride. */
  readonly words: number;
  /**
   * Word offsets of contiguous vec3s. Each offset needs two words after it inside the row.
   * The offsets are checked and stored. No per-slot view is created.
   */
  readonly vec3Fields?: readonly number[];
  /**
   * When `true`, the block is a `SharedArrayBuffer` from `SharedPartitionedBuffer`, the same opt-in as
   * `WorldSpec.sharedStorage`. The block is its own buffer, not `world.sharedMemory`.
   * `PartitionedBuffer` extends `ArrayBuffer`, so the unshared block is a plain `ArrayBuffer`.
   */
  readonly shared?: boolean;
};

/**
 * One flat word block bound to a world's slots.
 *
 * Construct it with {@link createWordBlock}. The two views and the shadow passed to {@link diffInto}
 * are caller-owned after that. `diffInto` and {@link index} allocate nothing.
 */
export class WordBlock {
  /** How many slots the block can address. The world's entity capacity. */
  readonly capacity: number;
  /** Words in one entity. The stride of {@link index}. */
  readonly words: number;
  /** Every slot's words, packed row-major. The same bytes as {@link floats}. */
  readonly ints: Int32Array;
  /** Every slot's words as floats. The same bytes as {@link ints}. */
  readonly floats: Float32Array;
  /** Declared vec3 word offsets. Three words starting at `index(slot, offset)`. */
  readonly vec3Fields: readonly number[];
  /** `true` when {@link ints} is a view of a `SharedArrayBuffer`. */
  readonly shared: boolean;
  readonly #entities: WordBlockHost["entities"];

  /**
   * Bind a block to `world`. Prefer {@link createWordBlock}.
   * @param world - Supplies the slot count and the high-water mark {@link diffInto} scans
   * @param spec - Row width, vec3 offsets, and the shared-storage opt-in
   */
  constructor(world: WordBlockHost, spec: WordBlockOptions) {
    if (!(world instanceof World)) throw new SpecError("createWordBlock requires a World");
    if (spec === null || typeof spec !== "object") throw new SpecError("createWordBlock spec must be an object");
    const words = spec.words;
    if (!Number.isInteger(words) || words < 1) {
      throw new SpecError(`words must be a positive integer, got ${String(words)}`);
    }
    if (spec.shared !== undefined && typeof spec.shared !== "boolean") {
      throw new SpecError("shared must be a boolean");
    }
    const listed = spec.vec3Fields ?? [];
    if (!Array.isArray(listed)) throw new SpecError("vec3Fields must be an array of word offsets");
    const fields: number[] = [];
    for (let i = 0; i < listed.length; i++) {
      const offset = listed[i]!;
      if (!Number.isInteger(offset) || offset < 0 || offset + 2 >= words) {
        throw new SpecError(
          `vec3 field ${String(offset)} needs three words inside 0..${String(words - 1)}`,
        );
      }
      for (let j = 0; j < fields.length; j++) {
        if (fields[j] === offset) throw new SpecError(`vec3 field ${String(offset)} is listed twice`);
      }
      fields.push(offset);
    }
    const capacity = world.entities.capacity;
    const cells = capacity * words;
    if (!Number.isSafeInteger(cells)) {
      throw new SpecError(`word block is too large: capacity ${String(capacity)} times words ${String(words)}`);
    }
    const shared = spec.shared === true;
    const byteLength = cells * 4;
    let bytes: ArrayBuffer | SharedArrayBuffer;
    if (shared) {
      if (!SharedPartitionedBuffer.isSupported()) {
        throw new SpecError("shared word block requires SharedArrayBuffer (a cross-origin isolated page)");
      }
      bytes = new SharedPartitionedBuffer(byteLength, capacity).buffer;
    } else {
      bytes = new ArrayBuffer(byteLength);
    }
    this.#entities = world.entities;
    this.capacity = capacity;
    this.words = words;
    this.ints = new Int32Array(bytes);
    this.floats = new Float32Array(bytes);
    this.vec3Fields = fields;
    this.shared = shared;
  }

  /**
   * `slot * words + ofs`. Does not allocate and does not check the indexes. `slot` is in
   * `[0, capacity)` and `ofs` is in `[0, words)`.
   */
  index(slot: number, ofs: number): number {
    return slot * this.words + ofs;
  }

  /**
   * Zero one entity's words. Call this when the slot is created and when it is destroyed.
   * @throws {ArgumentError} If `slot` is not an integer in range
   */
  clearSlot(slot: number): void {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.capacity) {
      throw new ArgumentError(`slot ${String(slot)} is outside 0..${String(this.capacity - 1)}`);
    }
    const start = slot * this.words;
    this.ints.fill(0, start, start + this.words);
  }

  /**
   * Write each slot in `[0, world.entities.highWater)` whose words differ from `shadow`.
   *
   * `shadow` is the same shape as {@link ints} (an int view, not the float view). A store through
   * either view changes those bits, so it shows up here and does not set a component dirty bit.
   * Allocates nothing and does not copy `shadow`. Copy it after sending.
   * @param shadow - Previous words, at least `highWater * words` cells
   * @param out - Receives differing slots in ascending order
   * @returns How many slots were written
   * @throws {ArgumentError} If the views are too short or `out` cannot hold every differing slot
   */
  diffInto(shadow: ArrayLike<number>, out: { readonly length: number; [index: number]: number }): number {
    return collectDirtyCells(this.ints, shadow, this.words, this.#entities.highWater, out);
  }
}

/**
 * Allocate one row-major word block for `world`'s slots.
 * @param world - The world whose capacity and high-water mark the block follows
 * @param spec - Row width, vec3 offsets, and the shared-storage opt-in
 */
export function createWordBlock(world: WordBlockHost, spec: WordBlockOptions): WordBlock {
  return new WordBlock(world, spec);
}
