import { $_RAW_RESTORE_KEY } from "@/constants.ts";
import { ArgumentError, SpecError } from "@/errors.ts";
import type { DynamicComponentInstance } from "@/types/component.ts";
import type { TypedArray, TypedArrayConstructor } from "@/types/partitions.ts";

type RingColumn = {
  readonly source: TypedArray;
  readonly copies: readonly TypedArray[];
  /** Index into the ring's instances, or -1 for a caller-supplied buffer with no component owner. */
  readonly owner: number;
};

const NO_BUFFERS: readonly TypedArray[] = [];

/**
 * A preallocated ring of numeric column copies for a subset of a world's components.
 *
 * "Subset" means a subset of components: every dense numeric column of each listed component is copied whole, at the
 * world's capacity length, so a ring costs `depth * capacity * bytesPerField` for each column. {@link capture} and
 * {@link restore} copy typed arrays in place. Nothing is allocated per call after construction. String and object
 * columns, tag components and capped (sparse) columns are rejected: this ring restores raw cell values, not
 * ownership, archetypes or side-column objects. A component left out of the ring is not read or written.
 * An optional list of numeric typed arrays (a flat word block's `ints`) is copied the same way. Those arrays
 * have no component owner, so a restore writes differing cells and does not mark a slot changed.
 *
 * {@link restore} tracks what it writes: each component with a cell that differs from the capture gets a new revision
 * (so `queryRevision` moves), and each owner slot whose cell differs is marked changed (so `getChanged` reports it).
 *
 * Cells are restored by slot. The ring stores no entity generations, so it cannot tell that a slot was freed and
 * reused since the capture: the new occupant gets the old occupant's values. Restore before slots can be reused (for
 * example inside one tick), or pair the ring with a world rollback scope when entities are created or destroyed.
 */
export class SnapshotRing {
  readonly #columns: readonly RingColumn[];
  readonly #instances: readonly DynamicComponentInstance[];
  /** Per-instance "a restored cell differed" flags, reused by every {@link restore}. */
  readonly #dirty: Uint8Array;
  readonly #depth: number;
  /** Index the next {@link capture} overwrites. */
  #next = 0;
  /** How many captures are stored, up to {@link depth}. */
  #count = 0;

  /**
   * Copy the dense numeric columns of `instances`, retaining `depth` captures.
   * @param instances - Component instances whose dense numeric columns are copied. Column views are kept.
   * @param depth - How many captures to retain. At least 1.
   * @param buffers - Extra numeric typed arrays to copy, such as a word block's `ints`. No owner is marked.
   * @throws {SpecError} If `depth` is not a positive integer, nothing is tracked, a buffer is not a numeric
   * typed array, or an instance has no dense numeric columns
   */
  constructor(
    instances: readonly DynamicComponentInstance[],
    depth: number,
    buffers: readonly TypedArray[] = NO_BUFFERS,
  ) {
    if (!Number.isInteger(depth) || depth < 1) {
      throw new SpecError(`SnapshotRing depth must be a positive integer, got ${String(depth)}`);
    }
    if (instances.length === 0 && buffers.length === 0) {
      throw new SpecError("SnapshotRing needs at least one component instance or buffer");
    }
    const columns: RingColumn[] = [];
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
        columns.push({ source, copies, owner: i });
      }
    }
    for (let i = 0; i < buffers.length; i++) {
      const source = buffers[i]!;
      if (
        !ArrayBuffer.isView(source) || source instanceof DataView || source instanceof BigInt64Array ||
        source instanceof BigUint64Array
      ) {
        throw new SpecError("SnapshotRing buffer must be a numeric typed array");
      }
      const copies: TypedArray[] = [];
      const Ctor = source.constructor as TypedArrayConstructor;
      for (let slot = 0; slot < depth; slot++) copies.push(new Ctor(source.length));
      columns.push({ source, copies, owner: -1 });
    }
    this.#columns = columns;
    this.#instances = instances.slice();
    this.#dirty = new Uint8Array(instances.length);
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
    this.#next = slot + 1 === this.#depth ? 0 : slot + 1;
    if (this.#count < this.#depth) this.#count++;
  }

  /**
   * Copy a stored capture back over the live columns. Cells that differ are written, their owners are marked changed
   * and each affected component's revision is bumped; cells already equal (by `Object.is`) are left untouched.
   * @param age - 1 is the most recent capture. Must be from 1 to {@link count}.
   * @throws {ArgumentError} If `age` is outside the stored captures
   */
  restore(age = 1): void {
    if (!Number.isInteger(age) || age < 1 || age > this.#count) {
      throw new ArgumentError(`SnapshotRing restore age must be from 1 to ${String(this.#count)}, got ${String(age)}`);
    }
    const slot = (this.#next - age + this.#depth) % this.#depth;
    const columns = this.#columns;
    const instances = this.#instances;
    const dirty = this.#dirty;
    dirty.fill(0);
    for (let i = 0; i < columns.length; i++) {
      const column = columns[i]!;
      const source = column.source;
      const copy = column.copies[slot]!;
      const owner = column.owner;
      const instance = owner >= 0 ? instances[owner] : undefined;
      let differed = 0;
      for (let cell = 0; cell < source.length; cell++) {
        const value = copy[cell]!;
        if (Object.is(source[cell], value)) continue;
        source[cell] = value as never;
        if (instance === undefined) continue;
        instance[$_RAW_RESTORE_KEY](cell);
        differed = 1;
      }
      if (differed === 1) dirty[owner] = 1;
    }
    for (let i = 0; i < instances.length; i++) {
      if (dirty[i] === 1) instances[i]![$_RAW_RESTORE_KEY](-1);
    }
  }
}
