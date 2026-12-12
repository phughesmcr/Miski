/**
 * A word-addressed block for a bytecode VM: one contiguous run of words per slot.
 *
 * This is not a Miski component. Miski columns are struct-of-arrays, so one entity's fields are not
 * adjacent. A VM wants array-of-structures: `words` ints, aliased as floats, with vec3s as three
 * contiguous floats. Views are allocated once and returned again on every call.
 *
 * Core never imports this module. It does not parse QuakeC or speak the Quake protocol.
 * A reuse delay belongs on `entities.setReuseVeto` once that exists; this module has no clock.
 */

/** One entity's words, with a stable int view, a stable float view, and stable vec3 views. */
export class WordBlock {
  /** How many entities the block can address. */
  readonly capacity: number;
  /** Words in one entity. Also the length of {@link row} and {@link floatRow}. */
  readonly wordsPerEntity: number;
  /** Every entity's words, packed slot-major. The same bytes as {@link floats}. */
  readonly ints: Int32Array;
  /** Every entity's words as floats. The same bytes as {@link ints}. */
  readonly floats: Float32Array;
  readonly #rows: readonly Int32Array[];
  readonly #floatRows: readonly Float32Array[];
  /** Declared vec3 word-offset to the per-slot float views. */
  readonly #vec3: Readonly<Record<number, readonly Float32Array[]>>;

  /**
   * Allocate one contiguous word block for every slot.
   * @param capacity - How many entities the block can address
   * @param wordsPerEntity - Words in one entity, also the float count
   * @param vec3At - Word offsets of contiguous vec3s. Each offset needs two words after it inside the entity.
   */
  constructor(capacity: number, wordsPerEntity: number, vec3At: readonly number[] = []) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`capacity must be a positive integer, got ${String(capacity)}`);
    }
    if (!Number.isInteger(wordsPerEntity) || wordsPerEntity < 1) {
      throw new RangeError(`wordsPerEntity must be a positive integer, got ${String(wordsPerEntity)}`);
    }
    const bytes = new ArrayBuffer(capacity * wordsPerEntity * 4);
    const ints = new Int32Array(bytes);
    const floats = new Float32Array(bytes);
    const rows: Int32Array[] = [];
    const floatRows: Float32Array[] = [];
    for (let slot = 0; slot < capacity; slot++) {
      const start = slot * wordsPerEntity;
      rows.push(ints.subarray(start, start + wordsPerEntity));
      floatRows.push(floats.subarray(start, start + wordsPerEntity));
    }
    const vec3: Record<number, Float32Array[]> = Object.create(null);
    for (let i = 0; i < vec3At.length; i++) {
      const offset = vec3At[i]!;
      if (!Number.isInteger(offset) || offset < 0 || offset + 2 >= wordsPerEntity) {
        throw new RangeError(
          `vec3 word offset ${String(offset)} needs three words inside 0..${String(wordsPerEntity - 1)}`,
        );
      }
      if (vec3[offset] !== undefined) throw new RangeError(`vec3 word offset ${String(offset)} is listed twice`);
      const views: Float32Array[] = [];
      for (let slot = 0; slot < capacity; slot++) {
        const start = slot * wordsPerEntity + offset;
        views.push(floats.subarray(start, start + 3));
      }
      vec3[offset] = views;
    }
    this.capacity = capacity;
    this.wordsPerEntity = wordsPerEntity;
    this.ints = ints;
    this.floats = floats;
    this.#rows = rows;
    this.#floatRows = floatRows;
    this.#vec3 = vec3;
  }

  /** The stable int view of one entity. The same object on every call. */
  row(slot: number): Int32Array {
    const view = this.#rows[slot];
    if (view === undefined) throw new RangeError(`slot ${String(slot)} is outside 0..${String(this.capacity - 1)}`);
    return view;
  }

  /** The stable float view of one entity. The same object on every call, and the same bytes as {@link row}. */
  floatRow(slot: number): Float32Array {
    const view = this.#floatRows[slot];
    if (view === undefined) throw new RangeError(`slot ${String(slot)} is outside 0..${String(this.capacity - 1)}`);
    return view;
  }

  /**
   * The stable 3-float view at a declared word offset.
   * @throws {RangeError} If `word` was not passed to the constructor, or the slot is out of range
   */
  vec3(slot: number, word: number): Float32Array {
    const rows = this.#vec3[word];
    if (rows === undefined) throw new RangeError(`word ${String(word)} is not a declared vec3 offset`);
    const view = rows[slot];
    if (view === undefined) throw new RangeError(`slot ${String(slot)} is outside 0..${String(this.capacity - 1)}`);
    return view;
  }
}
