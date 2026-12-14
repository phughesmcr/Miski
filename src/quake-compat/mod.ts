/**
 * A flat word block for a bytecode VM: one row-major buffer for every edict.
 *
 * Cell `slot * words + ofs` is one word. {@link WordBlock.ints} and {@link WordBlock.floats} alias those
 * bytes. A vec3 is three adjacent words in the row, not a view object per slot and not a separate column.
 * This is not a Miski component. Core does not import this module. It does not parse QuakeC or speak the
 * Quake protocol.
 *
 * A slot's row is zeroed when an entity is created in it, through `world.entities.onCreate`. Destroying an
 * entity leaves its row alone, so the engine decides which fields a freed edict keeps. A reuse delay is
 * `entities.setReuseVeto`. This module has no clock.
 *
 * A block can be created before the world is initialized. Creating entities cannot: a VM host whose load path is
 * synchronous registers no systems and calls `world.initSync()`, then creates at once.
 *
 * `saveWorld` and `loadWorld` do not carry the block: a load leaves its words as they were. Keep
 * {@link WordBlock.save} beside the world save and call {@link WordBlock.load} beside the load.
 *
 * World rollback does not restore the words either. Pass {@link WordBlock.rows} to `SnapshotRing` to capture and
 * restore them. A restore writes the differing words and marks no component, and {@link WordBlock.diffInto} sees
 * what it wrote.
 */

import type { SlotBuffer } from "@/checkpoint/snapshot-ring.ts";
import { collectDirtyCells } from "@/component/dirty-compare.ts";
import { ArgumentError, SpecError } from "@/errors.ts";
import { WorldSaveError } from "@/serialization/format.ts";
import { World } from "@/world/world.ts";
import { SharedPartitionedBuffer } from "@phughesmcr/partitionedbuffer";

/** "MQWB" read as a little-endian u32. */
const BLOCK_MAGIC = 0x4257514d;
const BLOCK_VERSION = 1;
/** Magic, version, words per row and row count, each a little-endian u32. */
const BLOCK_HEADER_BYTES = 16;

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
   * Whether the block is a `SharedArrayBuffer` from `SharedPartitionedBuffer`. Default: the world's
   * `sharedStorage` setting. The block is its own buffer, not `world.sharedMemory`.
   * `PartitionedBuffer` extends `ArrayBuffer`, so an unshared block is a plain `ArrayBuffer`.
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
  /** The block as slot rows, for `new SnapshotRing(instances, depth, [block.rows])`. */
  readonly rows: SlotBuffer;
  readonly #detach: () => void;

  /**
   * Bind a block to `world`. Prefer {@link createWordBlock}.
   * @param world - Supplies the slot count and the high-water mark {@link diffInto} scans
   * @param spec - Row width, vec3 offsets, and the shared-storage opt-in
   */
  constructor(world: World, spec: WordBlockOptions) {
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
    const shared = spec.shared ?? world.sharedMemory !== null;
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
    this.capacity = capacity;
    this.words = words;
    this.ints = new Int32Array(bytes);
    this.floats = new Float32Array(bytes);
    this.vec3Fields = fields;
    this.shared = shared;
    const ints = this.ints;
    this.rows = Object.freeze({ data: ints, stride: words, entities: world.entities });
    this.#detach = world.entities.onCreate((slot) => {
      ints.fill(0, slot * words, slot * words + words);
    });
  }

  /** Stop zeroing rows on create. Call this to drop a block while its world lives on. */
  detach(): void {
    this.#detach();
  }

  /**
   * `slot * words + ofs`. Does not allocate and does not check the indexes. `slot` is in
   * `[0, capacity)` and `ofs` is in `[0, words)`.
   */
  index(slot: number, ofs: number): number {
    return slot * this.words + ofs;
  }

  /**
   * Zero one entity's words. Creating an entity already does this for its slot.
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
   * The rows below `world.entities.highWater`, free slots included, as little-endian bytes. Take it together with
   * `saveWorld`, with no entity created in between. Allocates the returned array.
   */
  save(): Uint8Array {
    const rows = this.rows.entities.highWater;
    const cells = rows * this.words;
    const bytes = new Uint8Array(BLOCK_HEADER_BYTES + cells * 4);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, BLOCK_MAGIC, true);
    view.setUint32(4, BLOCK_VERSION, true);
    view.setUint32(8, this.words, true);
    view.setUint32(12, rows, true);
    const ints = this.ints;
    for (let i = 0; i < cells; i++) view.setInt32(BLOCK_HEADER_BYTES + i * 4, ints[i]!, true);
    return bytes;
  }

  /**
   * Replace every word with what {@link save} returned: the saved rows, then zero for the slots above them. Call it
   * together with `loadWorld` of the world saved at the same time. Nothing is written when it throws.
   * @throws {WorldSaveError} If `bytes` is not a block save, is truncated, has another row width, or holds more rows
   * than this world's capacity
   */
  load(bytes: Uint8Array): void {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < BLOCK_HEADER_BYTES) {
      throw new WorldSaveError("Not a word block save.");
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== BLOCK_MAGIC || view.getUint32(4, true) !== BLOCK_VERSION) {
      throw new WorldSaveError("Not a word block save, or one of another version.");
    }
    const words = view.getUint32(8, true);
    if (words !== this.words) {
      throw new WorldSaveError(`Word block save has ${words} words per row, this block has ${this.words}.`);
    }
    const rows = view.getUint32(12, true);
    if (rows > this.capacity) {
      throw new WorldSaveError(`Word block save has ${rows} rows, this world holds ${this.capacity}.`);
    }
    const cells = rows * words;
    if (bytes.byteLength !== BLOCK_HEADER_BYTES + cells * 4) {
      throw new WorldSaveError("Word block save is truncated or has trailing bytes.");
    }
    const ints = this.ints;
    for (let i = 0; i < cells; i++) ints[i] = view.getInt32(BLOCK_HEADER_BYTES + i * 4, true);
    ints.fill(0, cells);
  }

  /**
   * Write each slot in `[0, world.entities.highWater)` whose words differ from `shadow`.
   *
   * `shadow` is the same shape as {@link ints} (an int view, not the float view). A store through
   * either view changes those bits, so it shows up here and does not set a component dirty bit.
   * Slots are compared whether or not an entity lives there: a destroyed entity's slot is reported
   * while its words differ, so check `entities.isActive` or your own free flag if that matters.
   * Allocates nothing and does not copy `shadow`. Copy it after sending.
   * @param shadow - Previous words, at least `highWater * words` cells
   * @param out - Receives differing slots in ascending order
   * @returns How many slots were written
   * @throws {ArgumentError} If the views are too short or `out` cannot hold every differing slot
   */
  diffInto(shadow: ArrayLike<number>, out: { readonly length: number; [index: number]: number }): number {
    return collectDirtyCells(this.ints, shadow, this.words, this.rows.entities.highWater, out);
  }
}

/**
 * Allocate one row-major word block for `world`'s slots. Rows are zeroed from then on as entities are created.
 * @param world - The world whose capacity and high-water mark the block follows
 * @param spec - Row width, vec3 offsets, and the shared-storage opt-in
 */
export function createWordBlock(world: World, spec: WordBlockOptions): WordBlock {
  return new WordBlock(world, spec);
}
