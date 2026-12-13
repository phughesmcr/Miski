import { $_RAW_RESTORE_KEY, $_RESTORE_HOST_KEY } from "@/constants.ts";
import { ArgumentError, SpecError } from "@/errors.ts";
import type { DynamicComponentInstance } from "@/types/component.ts";
import type { TypedArray, TypedArrayConstructor } from "@/types/partitions.ts";

/** Unsigned views, so cells compare and copy bit for bit: NaN payloads and -0 survive. */
type BitView = Uint8Array | Uint16Array | Uint32Array;

type RingColumn = {
  readonly source: TypedArray;
  readonly copies: readonly TypedArray[];
  /** The live column's bytes as 32-bit words, or `null` when the column does not start on a word boundary. */
  readonly words: Uint32Array | null;
  readonly copyWords: readonly Uint32Array[];
  /** The live column in units of at most 32 bits: one per cell, or two for a 64-bit cell. */
  readonly units: BitView;
  readonly copyUnits: readonly BitView[];
  readonly unitsPerCell: number;
  readonly unitsPerWord: number;
  /** Index into the ring's instances of the component this column belongs to. */
  readonly owner: number;
};

/** View the whole `unit`s of a column's bytes. */
function bitView(column: TypedArray, unit: number): BitView {
  const length = Math.floor(column.byteLength / unit);
  if (unit === 4) return new Uint32Array(column.buffer, column.byteOffset, length);
  if (unit === 2) return new Uint16Array(column.buffer, column.byteOffset, length);
  return new Uint8Array(column.buffer, column.byteOffset, length);
}

/**
 * A preallocated ring of numeric column copies for a subset of a world's components.
 *
 * "Subset" means a subset of components: every dense numeric column of each listed component is copied whole, at the
 * world's capacity length, so a ring costs `depth * capacity * bytesPerField` for each column. {@link capture} and
 * {@link restore} copy typed arrays in place. Nothing is allocated per call after construction. String and object
 * columns, tag components and capped (sparse) columns are rejected: this ring restores raw cell values, not
 * ownership, archetypes or side-column objects. A component left out of the ring is not read or written.
 *
 * {@link restore} tracks what it writes: each component with a cell that differs from the capture gets one new
 * revision (so `queryRevision` moves), and each owner slot whose cell differs is marked changed (so `getChanged`
 * reports it). Cells are compared bit for bit, so `-0` differs from `0` and two NaN payloads differ.
 *
 * Restore covers the slots below the world's `entities.highWater`, taking the higher of its value at capture and its
 * value now. A slot at or above both held no entity at either time, so only an unguarded raw write could differ
 * there, and it is left as it is.
 *
 * Cells are restored by slot. The ring stores no entity generations, so it cannot tell that a slot was freed and
 * reused since the capture: the new occupant gets the old occupant's values. Restore before slots can be reused (for
 * example inside one tick), or pair the ring with a world rollback scope when entities are created or destroyed.
 */
export class SnapshotRing {
  readonly #columns: readonly RingColumn[];
  readonly #instances: readonly DynamicComponentInstance[];
  /** `highWater` of each instance's world at each capture: `[capture * instances + instance]`. */
  readonly #bounds: Uint32Array;
  /** Per-instance "a restored cell differed" flags, reused by every {@link restore}. */
  readonly #dirty: Uint8Array;
  /** Per-instance "this slot differed" flags: a slot several columns differ in is marked once. */
  readonly #slots: readonly Uint8Array[];
  readonly #depth: number;
  /** Index the next {@link capture} overwrites. */
  #next = 0;
  /** How many captures are stored, up to {@link depth}. */
  #count = 0;

  /**
   * Copy the dense numeric columns of `instances`, retaining `depth` captures.
   * @param instances - Component instances whose dense numeric columns are copied. Column views are kept.
   * @param depth - How many captures to retain. At least 1.
   * @throws {SpecError} If `depth` is not a positive integer, or an instance has no dense numeric columns
   */
  constructor(instances: readonly DynamicComponentInstance[], depth: number) {
    if (!Number.isInteger(depth) || depth < 1) {
      throw new SpecError(`SnapshotRing depth must be a positive integer, got ${String(depth)}`);
    }
    if (instances.length === 0) {
      throw new SpecError("SnapshotRing needs at least one component instance");
    }
    const columns: RingColumn[] = [];
    const slots: Uint8Array[] = [];
    for (let i = 0; i < instances.length; i++) {
      const instance = instances[i]!;
      const storage = instance.storage;
      if (storage === null) {
        throw new SpecError(`Component "${instance.name}" has no numeric columns`);
      }
      const partitions = storage.partitions as Record<string, unknown>;
      const keys = Object.keys(partitions);
      if (keys.length === 0) {
        throw new SpecError(`Component "${instance.name}" has no numeric columns`);
      }
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k]!;
        const column = partitions[key];
        if (Array.isArray(column)) {
          throw new SpecError(
            `Component "${instance.name}" field "${key}" is a string or object column, which SnapshotRing does not copy`,
          );
        }
        if (!ArrayBuffer.isView(column) || typeof (column as { getEntity?: unknown }).getEntity === "function") {
          throw new SpecError(`Component "${instance.name}" field "${key}" is not a dense numeric column`);
        }
        const source = column as TypedArray;
        const copies: TypedArray[] = [];
        const Ctor = source.constructor as TypedArrayConstructor;
        for (let slot = 0; slot < depth; slot++) copies.push(new Ctor(source.length));
        const unit = Math.min(source.BYTES_PER_ELEMENT, 4);
        const aligned = source.byteOffset % 4 === 0;
        columns.push({
          source,
          copies,
          words: aligned ? bitView(source, 4) as Uint32Array : null,
          copyWords: aligned ? copies.map((copy) => bitView(copy, 4) as Uint32Array) : [],
          units: bitView(source, unit),
          copyUnits: copies.map((copy) => bitView(copy, unit)),
          unitsPerCell: source.BYTES_PER_ELEMENT / unit,
          unitsPerWord: 4 / unit,
          owner: i,
        });
      }
      slots.push(new Uint8Array((partitions[keys[0]!] as TypedArray).length));
    }
    this.#columns = columns;
    this.#instances = instances.slice();
    this.#bounds = new Uint32Array(depth * instances.length);
    this.#dirty = new Uint8Array(instances.length);
    this.#slots = slots;
    this.#depth = depth;
  }

  /** How many captures this ring retains. */
  get depth(): number {
    return this.#depth;
  }

  /** How many captures are currently stored. */
  get count(): number {
    return this.#count;
  }

  /** Copy every tracked column into the next ring slot, overwriting the oldest capture once the ring is full. */
  capture(): void {
    const slot = this.#next;
    const columns = this.#columns;
    for (let i = 0; i < columns.length; i++) {
      const column = columns[i]!;
      column.copies[slot]!.set(column.source);
    }
    const instances = this.#instances;
    for (let i = 0; i < instances.length; i++) {
      this.#bounds[slot * instances.length + i] = instances[i]![$_RESTORE_HOST_KEY].highWater;
    }
    this.#next = slot + 1 === this.#depth ? 0 : slot + 1;
    if (this.#count < this.#depth) this.#count++;
  }

  /**
   * Copy a stored capture back over the live columns, up to the high-water mark (see the class docs). Cells that
   * differ are written, their owners are marked changed and each affected component's revision is bumped once; cells
   * with the same bits are left untouched.
   * @param age - 1 is the most recent capture. Must be from 1 to {@link count}.
   * @throws {ArgumentError} If `age` is outside the stored captures
   * @throws {WorldStateError} If called from inside a world's reuse veto
   */
  restore(age = 1): void {
    const instances = this.#instances;
    // Every world is checked before the first write.
    for (let i = 0; i < instances.length; i++) instances[i]![$_RESTORE_HOST_KEY].assertNotInReuseVeto();
    if (!Number.isInteger(age) || age < 1 || age > this.#count) {
      throw new ArgumentError(`SnapshotRing restore age must be from 1 to ${String(this.#count)}, got ${String(age)}`);
    }
    const slot = (this.#next - age + this.#depth) % this.#depth;
    const columns = this.#columns;
    const dirty = this.#dirty;
    dirty.fill(0);
    for (let i = 0; i < columns.length; i++) {
      const column = columns[i]!;
      const owner = column.owner;
      const captured = this.#bounds[slot * instances.length + owner]!;
      const current = instances[owner]![$_RESTORE_HOST_KEY].highWater;
      const cells = Math.min(column.source.length, captured > current ? captured : current);
      if (this.#restoreColumn(column, slot, cells, this.#slots[owner]!)) dirty[owner] = 1;
    }
    for (let i = 0; i < instances.length; i++) {
      if (dirty[i] === 1) instances[i]![$_RAW_RESTORE_KEY](this.#slots[i]!);
    }
  }

  /**
   * Write the differing cells among the first `cells` of one column, a word at a time, flagging their slots.
   * @returns whether any cell differed
   */
  #restoreColumn(column: RingColumn, slot: number, cells: number, changed: Uint8Array): boolean {
    const { words, units, unitsPerCell, unitsPerWord } = column;
    const copy = column.copyUnits[slot]!;
    const end = cells * unitsPerCell;
    let differed = false;
    let unit = 0;
    if (words !== null) {
      const copyWords = column.copyWords[slot]!;
      const whole = Math.floor(end / unitsPerWord);
      for (let word = 0; word < whole; word++, unit += unitsPerWord) {
        if (words[word] === copyWords[word]) continue;
        for (let u = unit; u < unit + unitsPerWord; u++) {
          if (units[u] === copy[u]) continue;
          units[u] = copy[u]!;
          changed[Math.floor(u / unitsPerCell)] = 1;
          differed = true;
        }
      }
    }
    // Cells past the last whole word, or all of an unaligned column.
    for (; unit < end; unit++) {
      if (units[unit] === copy[unit]) continue;
      units[unit] = copy[unit]!;
      changed[Math.floor(unit / unitsPerCell)] = 1;
      differed = true;
    }
    return differed;
  }
}
