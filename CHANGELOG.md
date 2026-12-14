# Changelog

## 1.0.0-beta.7 — 2026-12-14

- `world.initSync()` initializes a world with no systems before it returns, so
  synchronous code can create entities at once after construction. It throws
  `WorldStateError` if a system is registered, leaving the world uninitialized
  for `init()`. `createEcsWorld` worlds have `initSync()` too.

## 1.0.0-beta.6 — 2026-12-13

- `SnapshotRing` keeps a fixed number of in-place copies of the dense numeric
  columns of a component subset. `capture` and `restore` allocate nothing
  after construction. String and object columns, tags and capped columns are
  rejected. Ownership and archetypes are left to rollback.
- `SnapshotRing.restore` bumps the revision of each component whose cells
  differed and marks the differing owners changed, so `queryRevision` and
  `getChanged` see restored values. It stores no generations, so a slot reused
  since the capture gets the old values; this is documented.
- `SnapshotRing.restore` compares a 32-bit word at a time and marks each
  component once, so restoring 6 columns at 8192 slots takes about 30 µs when
  nothing changed (was 90 µs) and 165 µs when every cell did (was 420 µs).
  Cells are compared bit for bit: two NaN payloads differ, as `-0` and `0` do.
  It now covers only the slots below the highest `entities.highWater` the world
  has had, which rollback and `loadWorld` do not lower. A raw write to a slot
  that no entity has ever held is no longer reverted.
- The reuse veto guard also covers `relations.add` / `remove` / `removeAll`,
  `SnapshotRing.restore` and `loadWorld`, which now throw `WorldStateError`
  from inside the veto or a create listener.
- `SnapshotRing` takes an optional third argument, `buffers`: caller-owned
  `SlotBuffer`s (`{ data, stride, entities }`, slot `s` holding
  `[s * stride, (s + 1) * stride)`) copied and restored beside the components,
  with the same bound. They mark nothing. A ring may hold buffers
  alone. Use it for per-entity data that is not a component. `entities` is the
  world's `world.entities`.
- **Breaking (types):** `WorldEntityAPI` has a new required member,
  `onCreate`. Only code that implements the interface itself, such as a test
  double, needs to add it.
- `world.entities.onCreate(slot => ...)` runs for every newly created entity,
  by any route, before components are added, and returns a function that
  removes the listener. Rollback and `loadWorld` restore entities, so they do
  not call it. A listener must not change the world, and one that throws frees
  the slot. Creating entities stays allocation-free.

- `WorldSpec.sharedStorage: true` stores numeric columns in a `SharedArrayBuffer`
  via `SharedPartitionedBuffer`. The `world.sharedMemory` getter returns that
  buffer and its layout. `PartitionedBuffer` still extends `ArrayBuffer`, so it
  cannot itself be shared. The default stays a normal buffer. Sparse owner
  indexes stay on the creating thread, and column writes are not atomic.
  Construction throws `SpecError` when `SharedArrayBuffer` is unavailable.
  `EcsWorld` (`createEcsWorld`) forwards `sharedStorage`. Slot occupancy and
  generations are not shared, so a worker cannot tell which slots are live, and
  a capped (sparse) component's rows cannot be matched to slots off-thread.
  Save/load and rollback write into the shared columns in place.

- `world.entities.inSlotOrder()` walks live entities in ascending slot order up
  to `world.entities.highWater`, with no packing pass. The cursor reads
  occupancy on each step, so a destroy it has not reached is skipped and a
  create at or above the cursor is visited. `highWater` does not shrink when
  the top entity is destroyed. Rollback restores it. A world-save load sets it
  from the highest live slot, so a trailing hole is not preserved. `getActive`
  is unchanged: it is still a packed snapshot. The slot allocator keeps the
  mark where a slot becomes occupied (acquire and restore), so every creation
  route raises it, and the walk reads occupancy a word at a time to skip runs
  of free slots (8K-world walk 48.0 to about 32.5 µs).

- `world.entities.createAt(slot)` occupies an exact free slot, including one
  held back by `reservedSlots`. It rejects a live or out-of-range slot and does
  not move the next-fit cursor. `World` accepts `reservedSlots` and
  `slotPolicy: "next-fit" | "lowest-free"` (default `next-fit`, so generations
  still wrap slowly). `setReuseVeto(predicate)` makes `create` skip slots the
  predicate rejects; the predicate is caller-supplied, so no clock lives in
  the allocator, and `createAt` ignores it. The veto is not part of rollback
  or save state. `create(bundle)` and prefab spawns take a slot directly
  instead of counting eligible slots first (O(capacity) with a reserved band or
  a veto: 55 µs per create and destroy at 8K capacity, now 0.2 µs), and the
  allocator keeps a running count of occupied reserved slots. A veto that
  changes the world throws a `WorldStateError`, and a slot is re-checked after
  the veto answers. `createEcsWorld` accepts `reservedSlots` and `slotPolicy`.
- `WorldSpec.dirtySlots: true` records a sticky per-slot dirty bit for writes
  through the storage API (`set`, `setData`, the proxy, `markChanged`).
  `isDirty`, `clearDirty` and `getDirty` read and clear it. `refresh` does not.
  `getDirty` yields entities in ascending slot order. `isDirty` and `getDirty`
  throw on an uninitialized world, as `clearDirty` already did. A direct
  `storage.partitions` store does not set the bit: a Proxy on the column
  allocated about 0.48 bytes per write. Compare the cells instead.
  `world.components.collectDirty(component, shadow, out)` writes the owning
  entities whose dense numeric cells differ from a caller-owned shadow (one
  typed array per column, same lengths) into `out`, in slot order, and
  allocates nothing. Float columns are compared by their bits against a shadow
  of the same type. A flat row-major block uses
  `collectDirtyCells(current, shadow, stride, slotCount, out)`, which writes
  differing slots, comparing the bits of float views so integers stored in them
  are told apart. Neither copies the shadow; copy it after sending. Rollback and
  `loadWorld` set the sticky bit of every owner they give back or whose values
  they rewrite, capped and string / object fields included, and drop the bit of
  a slot that loses the component. An object field that restore gives a new
  reference (`clone` or `decode`) counts as rewritten unless its optional
  `equals(a, b)` hook returns `true`. `collectDirty` is bounded by `highWater`.
  The default is off, so worlds that never read the bits allocate no dirty-slot
  storage. The bits are not part of a save.
- **Behaviour change:** a rollback adds every owner it gives back or rewrites to
  the changed window, on top of the window captured with the scope. Before,
  `getChanged` held only the captured window.
- `@phughesmcr/miski/quake-compat` exports `createWordBlock(world, { words,
  vec3Fields, shared })`: one flat row-major buffer, `slot * words + ofs`, with
  `Int32Array` and `Float32Array` views of the same bytes. A vec3 is three
  adjacent words. No view is allocated per slot. A row is zeroed when an entity
  is created in its slot, and left alone on destroy; `clearSlot` zeros one by
  hand and `detach` stops the zeroing. `diffInto(shadow, out)` is
  `collectDirtyCells` over `[0, highWater)`, free slots included. The block is
  a `SharedArrayBuffer` from `SharedPartitionedBuffer` (its own buffer, not
  `world.sharedMemory`) when the world has `sharedStorage`, or as `shared` says,
  and throws `SpecError` when `SharedArrayBuffer` is missing. Pass `block.rows`
  to `SnapshotRing` to capture it. `saveWorld` does not carry the block:
  `block.save()` returns its rows and `block.load(bytes)` puts them back beside
  `loadWorld`. Core does not import this module. A reuse
  delay is `entities.setReuseVeto`.

## 1.0.0-beta.5 — 2026-11-22

- An invalid component, tag, relation or system spec throws a `SpecError`
  that says what is wrong, instead of only `Invalid component specification.`
  or `Invalid system specification`. The message names the offending name,
  property or option and the rule it broke, e.g.
  `Invalid component specification: schema property "size" is a reserved name (reserved: ...)`,
  `component name "1abc" must match /^(?![0-9])[a-zA-Z0-9$_]+$/` or
  `maxOwners must be a positive integer no greater than 4294967295, got 0`.
  What is accepted is unchanged, and the error is still a `SpecError`. The
  README's Components section now lists the naming rule and the reserved
  names.
- `saveWorld` gathers numeric columns through one loop per element type instead
  of one shared, megamorphic loop. Output is byte-identical; a 20K-entity save
  with six numeric types drops from about 6.3 ms to 0.31 ms.
- Note for Deno users: Deno's default dependency-age policy may refuse a Miski
  release published in the last few hours. Pass
  `--minimum-dependency-age=0` to `deno add` / `deno install` to take it at
  once.

## 1.0.0-beta.4 — 2026-11-21

- **Breaking:** the `world.components` verbs are renamed to match
  `world.relations`, `ComponentInstance` and every other ECS library. Arguments
  and behaviour are unchanged:

  | Before | Now |
  | --- | --- |
  | `addToEntity` | `add` |
  | `removeFromEntity` | `remove` |
  | `entityHas` | `has` |
  | `getEntityData` / `getEntityDataOrThrow` | `getData` / `getDataOrThrow` |
  | `setEntityData` | `setData` |
  | `readEntityDataInto` | `readDataInto` |
  | `addToEntities` / `removeFromEntities` | `addMany` / `removeMany` |

  A word-boundary find-and-replace in that order (longest names first)
  migrates a codebase.
- **Breaking:** `world.components.getOwners` and `getChanged` throw
  `NotRegisteredError` for a component the world has not registered, as `getData`, `readDataInto` and every
  `world.relations` call already did. They returned `undefined`, so their
  return types lose `| undefined`: drop the `!` or `?? []` at call sites, and
  use `isRegistered` first if a component may be absent. `getOwners` /
  `getChanged` are typed `BorrowedEntityIterator` (the same
  `IterableIterator<Entity>` as before).
- `world.components.getOwners(C)`, `world.components.getChanged(C)` and
  `world.relations.getChanged(R)` return a separate pooled iterator per call
  instead of one shared cursor per component or relation, so nested loops over
  the same component or relation see every pair. A 3×3 nested loop over 3
  owners used to yield 3 pairs. As with `query()`, an iterator returns to its
  pool when the loop finishes or breaks, so warm loops still allocate nothing;
  don't call `next()` on one after it reports `done`. `relations.getChanged`
  is typed `BorrowedEntityIterator` (the same `IterableIterator<Entity>`).
- **Breaking (types):** `world.components.getInstances(components)` is no
  longer part of `WorldComponentAPI`. It was query plumbing; map
  `getInstance` over the list instead.
- **Breaking:** `world.components.has` (formerly `entityHas`) throws `NotRegisteredError` for an
  unregistered component instead of returning `false`, so every
  `world.components` call except `getInstance` and `isRegistered` now follows
  the rule. It still returns `false` for an inactive entity. Check
  `isRegistered` first where a component may be absent.
- **Breaking:** `canonicalizeStoredValue` is no longer exported. Every guarded
  write path already applies it.
- **Breaking (types):** `Query` no longer exposes `allEntries`, `anyEntries`,
  `noneEntries`, `includeEntries` or `dependencyComponents`, and
  `NormalizedQueryComponentEntry` is no longer exported. They were
  normalisation internals; `all`, `any`, `none` and `include` remain.
- **Breaking:** the allocating `*Snapshot` helpers are gone. Replace
  `entities.querySnapshot(q)` with `entities.toArray(entities.queryList(q))`
  or `Array.from(entities.query(q))`, `entities.getActiveSnapshot(...)` with
  `Array.from(entities.getActive(...))`, and
  `components.getChangedSnapshot(C)` / `getOwnersSnapshot(C)` with
  `Array.from(components.getChanged(C))` / `Array.from(components.getOwners(C))`.
- `CommandBuffer.instantiate(prefab, overrides?)` queues a prefab instance and
  returns a pending entity, as `spawn` does for a bundle. Overrides merge over
  the prefab's defaults as in `entities.instantiate`, may hold pending
  entities in `field.entity()` fields, and are validated when queued, as are
  the prefab's components. Relations are not part of a prefab: queue them with
  `commands.relate`, which accepts the pending handle. Steady-state queuing and
  flushing stays allocation-free (new `bench:gc` budget), except that an
  override on a component with more than 31 fields builds a fresh object at
  flush.
- The JSR module docs link to the README guides for scheduling, prefabs,
  relations, checkpoints and rollback, and world saves.
- `Schedule` gains `tick`, `fixedTick` and `elapsed` getters, beside
  `accumulator`, so code that reads the clock every frame no longer allocates
  the object `getClock()` returns. `getClock()` / `setClock()` are unchanged
  and remain the way to save and restore the clock.
- Docs: the README and the `SystemSpec.argCount` doc say that `argCount` must
  equal the parameters the callback declares after `components` and
  `entities`, so a scheduled callback that leaves out `ctx` takes
  `argCount: 0`. CONTRIBUTING shows how to use a git checkout from another
  project with Deno `links`, and asks for dependency bumps to be published a
  day before a release because of Deno's minimum dependency age.
- The world-save compatibility promise from 1.0.0 is written down (README,
  "World saves"): every 1.x release reads every save and document written by
  any 1.x release from 1.0.0 on, older releases reject newer saves rather than
  misread them, and the format version changes only when the bytes or document
  shape do, in a minor release. Nothing about the format changed.
- `docs/api-comparison.md` compares the public API with bitECS, Koota, Becsy,
  miniplex, ECSY, ape-ecs, flecs and Bevy, and proposes the 1.0 surface.
- Miski imports and runs on runtimes without `Float16Array` (before Chrome 135
  or Node 24, for example). Beta.3 referenced it when the module loaded, so the
  import threw a `ReferenceError` there. Only `Float16Array` columns need it
  now; on such a runtime, loading a save with an `f16` column, or turning it
  into a document, throws `WorldSaveError`.

## 1.0.0-beta.3 — 2026-11-20

- **Breaking:** the per-world owner cap is named `maxOwners` everywhere, matching
  what it limits (a world's own size stays `capacity`). Rename
  `new Component({ maxEntities })`, `Component#maxEntities`, the schema tag
  form `{ maxEntities }` and `WorldSaveComponentLayout.maxEntities` to
  `maxOwners`. There is no deprecated alias. Save bytes and schema hashes are
  unchanged.
- Staged string / object values no longer stay referenced until the next
  `refresh()`: every write path releases them once they are committed or
  discarded, including failed adds, bundles, prefab spawns and checkpoint
  applies.
- Component lookup by definition indexes a compact per-world array instead of
  a sparse array keyed by the process-wide definition id, so it stays fast
  however many components were defined before the world's.
- Component specs are validated and lowered to their storage schema in one
  pass over the schema instead of about five.
- Internal: component ownership and changed lists share one `SlotSet` sparse
  set, and rollback snapshots, saves and writes read one `ComponentState`
  type.
- **Breaking:** internal helpers are no longer exported from `mod.ts`:
  - `isValidComponentSpec`, `isValidQuerySpec`, `isValidWorldSpec` and
    `isValidName`. `new Component`, `new Query` and `new World` already throw
    `SpecError` for an invalid spec or name; catch that instead.
  - `mergeComponentSchemas` (only tests used it).
  - The types `Partition` and `PartitionStorage` (PartitionedBuffer internals;
    use `ComponentPartitions` / `ComponentStorage`) and `SchemaValues` (an
    alias of `ComponentValue`; use `ComponentValue`).

- **Breaking:** every failure the library throws is now a `MiskiError`, so
  `isMiskiError(error)` catches them all. Code that caught `TypeError`,
  `RangeError` or `Error` from Miski must catch the new class instead; messages
  are unchanged.
  - Two new classes: `ArgumentError` (a malformed call argument: bundle shape, a
    component repeated or a relation passed in a bundle, batch entity lists,
    `Schedule.run(dt)` / `setClock`, an unknown `Schedule.getOrder` phase,
    invalid or stale `CommandBuffer` entity handles, prefab counts, foreign
    checkpoints) and
    `RelationCycleError` (an acyclic relation would form a cycle).
  - Schema, `field.*`, `Component`, `Prefab` and `createEcsWorld` config errors
    throw `SpecError`; non-object payloads and data reads on tags throw
    `ComponentDataError`; `maxOwners` owner caps throw `CapacityError`;
    `relations.setData` on a missing pair throws `ComponentOwnershipError`; an
    unknown name in `EcsWorld.spawn` throws `NotRegisteredError`.
  - `NoComponentsFoundError` is removed; nothing threw it.
- **Breaking:** the world-save format version is 2. Version 1 saves and
  documents (written before f16 columns and the relation section were added)
  are rejected with a `WorldSaveError` naming both versions.
- **Breaking:** `saveWorld` throws `WorldSaveError` instead of `RangeError`
  when `into` is not 8-byte aligned, and `loadWorld` / `readWorldSaveHeader`
  throw `WorldSaveError` instead of `TypeError` for input that is not a
  `Uint8Array`.
- `loadWorld` keeps restoring entity generations exactly rather than keeping
  each slot's highest generation as rollback does: worlds with different
  histories that load one save must issue the same handles afterwards. Its
  documentation now says why.
- **Breaking:** the world-save API is consolidated (these names only existed
  on the unreleased branch, but code written against it must change):
  - `saveWorldInto(world, target): number` and `measureWorldSave(world)` are
    folded into `saveWorld(world, into?)`. With an 8-byte-aligned `into` large
    enough for the save it writes there and returns a view of it (`into` itself on
    an exact fit, else `into.subarray(0, length)`, the same view object while the length is unchanged, so a reused buffer
    still allocates nothing); otherwise it returns a fresh array and leaves
    `into` untouched. Each object field's `encode` hook now runs once per save
    instead of once to measure and once to write. To pre-size a buffer, use the
    `byteLength` of a first `saveWorld(world)` or of `readWorldSaveHeader`.
  - `worldSaveToJSON` / `worldSaveFromJSON` → `worldSaveToDocument` /
    `worldSaveFromDocument`.
  - `describeWorldSaveLayout` → `worldSaveLayout`.
  - `WorldSaveHeader.formatVersion` is removed; it always equalled the reader's
    own version, since a save with another version is rejected. The format is
    versioned but may still change before 1.0.
- World-save documents keep a field or relation named `__proto__` as an own
  key of `values` / pair data instead of setting the object's prototype.
- `loadWorld` sorts each relation's target lists once (during validation)
  instead of twice, cutting a relation-heavy load's allocations by about 40%.
- `loadWorld` documents that it restores entity generations exactly, so a
  handle held from before the load may refer to a different entity after it,
  and that it checks a save's structure, not a checksum of its body.
- **Breaking:** `WorldRollbackScope` is the one rollback API. The free
  functions `captureWorldRollbackPoint`, `commitWorldRollbackPoint` and
  `restoreWorldRollbackPoint` and the `WorldRollbackPoint` type are removed.
  Replace `const point = captureWorldRollbackPoint(world)` with
  `const scope = new WorldRollbackScope(world)`, and
  `restoreWorldRollbackPoint(world, point)` / `commitWorldRollbackPoint(world,
  point)` with `scope.restore()` / `scope.commit()`; or open the scope with
  `using` so leaving the block restores the world.
- **Breaking:** rollback errors are `WorldStateError`. Opening a second scope
  on a world threw a plain `Error`, and using a closed scope threw a
  `TypeError`; both now throw `WorldStateError`.
- **Breaking:** `commit()` and `restore()` close the scope even when they
  throw (for example on a destroyed world), as `WorldRollbackScope` already
  did. The removed free functions left a point usable after a failed call.
- `WorldRollbackScope` holds its captured state in private fields, and the
  world validates it once per commit or restore instead of twice. `mod.ts` no
  longer re-exports rollback through `world.ts`.
- Document `applyCheckpoint`'s atomicity: it checks entities, payloads, caps
  and relation pairs before writing and throws with the world unchanged if any
  fails, but writes through the public paths, so a throwing object-field
  `create()` / `clone()` hook can leave it partly applied. Wrap it in a
  `WorldRollbackScope` to make it all-or-nothing.
- **Breaking:** `world.systems.create(system)` is renamed
  `world.systems.register(system)`. It still returns the system's instance.
  `Schedule` is now the documented way to run systems; `world.systems` owns
  their lifecycle. Calling an instance directly still works but bypasses
  schedule state (enabled, `runIf`, ordering, commands, refresh).
- **Breaking:** `world.systems.destroy(system)` resolves `false` for a system
  that is not registered instead of rejecting with `NotRegisteredError`, and
  resolves `true` once it is destroyed. The new `world.systems.destroyOrThrow`
  rejects as before. `SystemHookContext.destroySystem` mirrors `destroy`.
- **Breaking (types):** `WorldContext` is now `Pick<World, ...>` of the same
  members plus `onReady`, so it can't drift from `World`. `refresh` gains its
  optional `retainChanged` / `retainTransitions` parameters.
- **Breaking (types):** `SystemInstance<T>` takes one type parameter; the
  unused `TReturn` and `TArgs` parameters are gone.
  `ParametersExceptFirstTwo` is no longer exported.
- **Breaking:** `isValidSystemSpec` is no longer exported; `new System()`
  throws `SpecError` for an invalid spec.
- New `SystemArgCount` type (`0 | 1 | 2 | 3 | 4`), now the type of
  `System.argCount` and `SystemSpec.argCount`.
- `SystemManager.inHook` is marked `@internal`.
- **Breaking:** `world.relations.getInstance(relation)` returns `undefined`
  for an unregistered relation, like `components.getInstance`. The throwing
  form is now `getInstanceOrThrow(relation)`. Both return one cached view per
  relation instead of allocating a new object and closure on every call.
- **Breaking:** `world.relations.remove(relation, source, target)` requires
  `target`. Use `removeAll(relation, source)` (it returns the number of pairs
  removed) to drop every target; `remove(r, s)` returned `removeAll(r, s) > 0`.
- **Breaking:** `world.relations.has(relation, source, target)` requires
  `target`. The no-target form is the new `hasAny(relation, source)`.
- **Breaking:** `world.relations.queryList` is relation-first like every other
  relation call: `queryList(relation, target, query)` (was
  `queryList(query, relation, target)`).
- `CommandBuffer.relate(relation, source, target, data?)` and
  `unrelate(relation, source, target)` queue `world.relations.add` and
  `remove`. Either end may be a pending entity from `spawn` on the same buffer.
  At flush, a pair whose source or target is no longer active is skipped, and
  errors (a cycle, say) are annotated with the pair. Queuing and flushing them
  does not allocate.
- Fix: a pending entity from `CommandBuffer.spawn` used as a `field.entity()`
  value (in `spawn`, `add` or `set` data) now resolves to the spawned entity at
  flush. Before, it reached the world's validation as a negative handle and the
  command failed, so a parent and a child pointing at it could not be spawned
  in one buffer. If the spawn failed or its entity was destroyed earlier in the
  flush, the field is written as `null`, like other dead queued references. A
  pending handle from another buffer or an earlier flush now throws a
  `SpecError` when queued. `CommandBuffer` data parameters use the new
  `CommandData` / `CommandBundle` types, which accept `PendingEntity` in
  `field.entity()` fields.
- `CommandBuffer` component commands that are given a relation now say to use
  `relate` / `unrelate`.
- **Breaking:** `world.components` follows the library naming rule: a plain
  name returns `undefined` (or `false`) when the thing is absent, and the
  `OrThrow` name throws.
  - `getEntityData` now returns `undefined` for an inactive entity, a
    non-owner or a tag component; it is the old `readEntityData`. The old
    throwing `getEntityData` is now `getEntityDataOrThrow`. Code that relied on
    `getEntityData` throwing still compiles, so search for it when upgrading.
  - `readEntityData` is removed; use `getEntityData`.
  - `require` is renamed `getInstanceOrThrow`.
- **Breaking:** component values now have three documented access tiers: (a)
  the hot path `instance.storage.partitions[key][slot]`, (b) the guarded cursor
  `instance.proxy` (plus `instance.get` / `instance.set`), and (c) the
  world-level `getEntityData` / `getEntityDataOrThrow`, `readEntityDataInto`
  and `setEntityData`. Redundant forms are removed:
  - `ComponentInstance.partitions`; use `instance.storage.partitions`
    (`instance.storage` is `null` for tag components).
    `RelationInstance.partitions` is unchanged.
  - `ComponentInstance.getAt` / `setAt`; use `instance.get` / `instance.set`
    with the entity handle, or `storage.partitions` for raw slot access.
  - `ComponentStorage.get` / `set` and the `StorageCell` type; index
    `storage.partitions` instead.
- **Breaking:** an invalid numeric value (non-finite, or outside a float
  column's range) now throws `ComponentDataError` on every write path,
  including `instance.set`, the proxy, prefab definitions, relation data and
  `canonicalizeStoredValue`. Before, some paths threw `TypeError`. The
  messages now say `data field "x"` throughout.
- `getEntityData` / `readEntityDataInto` no longer fall back to `NaN` for an
  unmapped cell (which would decode a bool as `true`); they use the field's
  default.
- Rollback capture resolves each object field's `clone` hook once per column
  instead of once per owner.
- Internal: removed `ComponentManager.copyInstanceEntityData` (test-only) and
  `getEntityComponents` (bench-only, allocating).

- Fix world-save loads from a Node `Buffer` whose `byteOffset` is not a
  multiple of 8 (common for pooled `fs.readFileSync` Buffers): `loadWorld`,
  `readWorldSaveHeader` and `worldSaveToDocument` threw "Not a Miski world save
  (bad magic)" because `Buffer#slice` returns a view, not the aligned copy the
  reader needs. The parsed layout block is also now always a copy, never a view
  into the caller's Buffer.
- `Schedule` drops systems that are no longer registered in the world
  (destroyed with `world.systems.destroy()`, or unregistered by a failed
  `init`). Before, `has()` stayed `true` and every `run()` threw "System is
  not ready" until `remove()` was called. Re-registering the system on the world
  does not re-add it; `add()` it again. The check costs one identity
  comparison per `run()`.
- `World.destroy()` rejects with an `AggregateError` of every failure when more
  than one system destroy hook fails. A single failure is still rethrown as is.
- Fix: `ComponentInstance.set()` no longer moves the shared
  `instance.proxy` cursor. Before, `inst.set(b, "x", 9)` left a proxy that a
  system had pointed at `a` reading and writing `b`. Single-field writes now go
  through per-column writers that the proxy setters share, so validation,
  encoding, change marking and revision bumps are unchanged. `set` checks
  ownership once instead of twice.
- **Breaking:** component and relation schemas no longer accept
  PartitionedBuffer's `[Ctor, initial]` column tuple. It was never fully
  supported: the initial value was dropped and storage started at 0, and
  `compileComponentSchema` already rejected it. `new Component`, `new Relation`,
  `compileComponentSchema` and `componentSchemaHash` now throw a `SpecError`
  naming the column (not the generic `TypeError`). Declare the bare
  typed-array constructor instead.
- **Breaking (types):** `ComponentFieldSpec` is now `TypedArrayConstructor |
  FieldDescriptor`, `SchemaPropertyArray` drops its tuple branch, and
  `DataRelationSpec` and `createEcsWorld` relation-option schemas are
  `Record<string, TypedArrayConstructor>`. A
  schema annotated with PartitionedBuffer's `Schema<T>` (whose properties allow
  tuples) no longer type-checks as a component schema; use `FieldSchema<T>` or
  `defineComponentSchema`.
- **Breaking (types):** `StorageProxySpec` no longer has `markChanged`; the
  `StorageProxy` constructor now takes a required `writers` map (from the
  internal column writers) instead of `coercionScratch`, `sideFields` and
  `componentName`; and `ComponentInstanceSpec` gains required `writers` and
  `capacity`. These only matter if you construct `StorageProxy` or
  `ComponentInstance` yourself.
- Add `WorldRollbackScope`: a rollback point for `using` blocks. Leaving the
  block without `commit()` restores the world, so a throw can't leave the
  world's one rollback scope open (which blocked every later capture and world
  load). It also has `restore()` and `isOpen`. On a world that is no longer
  initialized, disposal just drops the point.
- `World` implements `Symbol.asyncDispose`: `await using world = new World(spec)`
  destroys it when the scope exits, even on a throw. A never-initialized or
  already destroyed world is left alone; overlapping disposals share one
  teardown, and a failed teardown can be retried.
- Command-buffer flush errors are annotated with the failing command for any
  real `Error`, including ones from another realm (`Error.isError`).
- README: a recipe for yielding to the browser between `Schedule.run()` calls.
- Support `Float16Array` component columns (requires
  `@phughesmcr/partitionedbuffer` ^0.5.0, now the minimum). Schemas hash it as
  `f16`; hashes of existing schemas are unchanged. World saves use the new field
  type code 12 (`"f16"`), so saves without f16 columns are byte-identical and
  older versions reject f16 saves as an unknown field type.
- `World.destroy()` is idempotent: on a destroyed world it now resolves without
  doing anything instead of throwing. A call while teardown is still running
  still rejects ("World is being destroyed").
- Add non-numeric component fields with `field.bool()`, `field.enum([...])`,
  `field.entity()`, `field.string()` and `field.object<T>({ create?, clone? })`.
  Bool, enum and entity fields use typed columns in the world buffer (`0 / 1`,
  the label index, and the packed handle with `-1` for none). String and object
  fields use capacity-length JS arrays indexed by slot. All of them appear in
  `storage.partitions`. Guarded writes check value types; entity fields reject
  handles that are not live; guarded reads decode values, and an entity field
  reads `null` once its target is destroyed. New owners start at `false`, the
  first label, `null`, `""`, or `create()`. Removing a component releases its
  string and object values. Rollback and checkpoints copy object references,
  or call `clone` when it is given.
  Object fields also accept `encode` / `decode` hooks (a JSON-safe
  `string | number | null` form) for saving worlds; neither is hashed.
- Export `cloneFieldValue` (copies a value the way rollback and checkpoints
  do) and `isFieldDescriptor`.
- `Component.schema` now returns the declared schema, including field
  descriptors. `Component.isTag` is `false` for components with only string or
  object fields. Numeric schema hashes are unchanged.
- `ComponentCheckpoint` payloads and `ComponentData` / `ComponentValue` for
  field columns are no longer numbers. `ComponentInstance.get` keeps a
  `string`-key overload typed `number`, so cast results from untyped instances.
  `StorageProxySpec<T>` requires `T extends SchemaOrNull`.
- Add prefabs: immutable entity templates defined with `new Prefab({ name, extends?, components })`.
  `extends` flattens a parent prefab at definition time, and child fields override the parent's field by
  field. Prefabs live outside every world, so they use no entity slot and never appear in queries. Create
  instances with `world.entities.instantiate` / `instantiateOrThrow`, or all-or-nothing in bulk with
  `instantiateMany` / `instantiateManyOrThrow`, which return a borrowed list. Override tuples merge per field
  over the defaults and may add components. An instance is indistinguishable from `createWith` with the
  equivalent bundle, and steady-state instantiation allocates nothing. `EcsWorld` gains `prefab`,
  `instantiate` and `instantiateMany` for named specs.
- World saves record `field.*` hash tags (`bool`, `entity`, `enum:[...]`) as field types, so the layout check
  catches kind changes and reordered enum labels.
- World saves support `field.string()` and `field.object()` fields. Strings are written as UTF-8 (an offset table
  plus a heap), and `saveWorld` into a reused buffer stays allocation-free for them; a string with a lone surrogate throws
  `WorldSaveError`. Object fields are saved through their `encode` / `decode` hooks, which are never called with
  `null`; a component whose object field has no hooks throws `WorldSaveError` naming the field. Loads run every
  `decode` before changing the world, so a throwing hook leaves it untouched. The document holds strings as
  strings and object cells as `WorldSaveObjectValue` (`{ number: "NaN" }` and so on for numbers JSON cannot hold).
  `WorldSaveComponentDocument.values` is now typed `WorldSaveFieldValues`.
- World saves support relations. A RELATIONS section holds each relation's row pool, sources and pairs in store order,
  target lists, changed sources and live pair data, so a loaded world returns the same `getTargets`, `getSources` and
  `traverse` order and hands out the same rows. The layout records `exclusive`, `acyclic`, `onDeleteTarget` and pair
  fields (`WorldSaveLayout` components gain an optional `relation`), and every load checks pairs, rows, target lists
  and acyclic chains before changing the world. The document gains `relations`, keyed by relation name and present
  only when the layout has relations (`WorldSaveRelationDocument`, `WorldSaveRelationPair`). Saves of worlds without
  relations are unchanged, and `saveWorld` into a reused buffer stays allocation-free with relations.
- Command buffers carry `field.*` values through their side column. A queued entity-ref value whose target died
  before the flush is written as `null` instead of failing the command; direct guarded writes still reject dead
  handles.
- Prefabs reject relations, in definitions and in instantiate overrides (a pair needs a target in a specific
  world); attach pairs with `world.relations` after instantiating. Relation pair data stays numeric: `field.*`
  descriptors in a relation schema throw `SpecError`.
- Prefabs support `field.*` columns. Defaults are logical values (`Prefab.get` returns booleans, enum labels and
  strings). Entity-ref defaults must be `null`; pass targets as instantiate overrides. An object field with no prefab
  value calls `create()` for each instance; a given object value is cloned per instance and needs the field's `clone`
  hook, or the prefab is rejected at definition. Null and primitive object-field values are stored as is.
- Post-merge review fixes:
  - Command buffers reject relation components when queuing, as the direct calls do, instead of at flush.
  - Relation pair data treats `undefined` values as absent.
  - Applying a checkpoint whose relation pairs are unchanged keeps each target's source order and marks nothing
    changed.
  - World loads reject bool, enum and entity cells outside their field type, and next generations that would
    reissue a live handle once masked.
  - Nested `instantiateMany` calls each keep their own borrowed list.
  - A throwing `create()` / `clone()` hook, or a rejected `CommandBuffer` command, no longer keeps already-staged
    string and object values alive.
- Add entity relations and hierarchies. A `Relation` registers in
  `WorldSpec.components` like a component. Its presence is a tag, so queries
  match any target without archetype fragmentation, and pairs live in a side
  index reached through the new `world.relations` API: `add`, `remove`,
  `removeAll`, `has`, `getTarget`, `getTargets`, `getSources`,
  `getAllTargets`, `queryList`, `getData`, `readDataInto`, `setData`,
  `getChanged`, `traverse` and `getInstance`. Relations may be exclusive
  (`exclusive`) and cycle-free (`acyclic`), carry typed per-pair data, and
  destroy their sources when a target is destroyed
  (`onDeleteTarget: "cascade"`); by default only the pairs are removed.
  Rollback and component checkpoints restore pairs, order and data exactly.
  `createEcsWorld` accepts `relations`. The generic component add and remove
  APIs throw a `TypeError` for relation tags. `WorldContext` gains
  `relations`.
- Add `Schedule`, a system scheduler. Systems run in user-defined phases, in
  insertion order adjusted by `before` / `after` constraints (deterministic;
  cycles throw `SpecError` naming the path). Contiguous fixed phases run once
  per fixed step from an accumulator (`fixedStep`, `maxFixedSteps`, `alpha`); a
  step is due within a relative `1e-9` of `fixedStep`, so frame `dt`s that
  should add up to one step (nine `1 / 540` frames against `1 / 60`) don't
  delay it by a frame through rounding. Systems get one reused
  `ScheduleContext`; declare `argCount: 1` (or `0`) to keep calls
  allocation-free. A system without `argCount` still runs but may allocate per
  call; `argCount` 2 to 4 throws `SpecError` and fails to type-check.
  `runIf` and `setEnabled` skip systems; `setEnabled` returns `false` for a
  system not in the schedule. `run(dt)` refreshes the world once at
  the end, like `world.frame`, and is allocation-free in steady state.
  `getClock()` / `setClock()` save and restore its clock as plain data
  alongside a world save or rollback point (between runs only); `setClock`
  reduces an `accumulator` of a whole `fixedStep` or more to its remainder.
- Add `CommandBuffer` for deferred `spawn` (with a bundle, returning a
  `PendingEntity`), `destroy`, `add`, `set` and `remove`. Queuing validates
  and copies data; `flush()` applies commands in order like the direct calls
  and skips commands for inactive entities. A failing command does not stop
  the flush: the rest still apply and the first error is rethrown. Non-numeric
  schema fields are queued by reference and validated at flush. A `Schedule`
  flushes its buffer at the end of each phase.
- Add whole-world saves. `saveWorld(world, into?)` (no allocation with a
  reused buffer) writes entity handles and generations, allocator state,
  component ownership, values and changed lists, archetype registry order and
  the open transition window. `loadWorld` replaces an initialized world's state
  with a save so that it behaves exactly like the saved world, including future
  entity handles and every iteration order. Loads validate the whole save
  first and throw the new `WorldSaveError` without changing the world. A save
  loads only into a world with the same layout; `loadWorld`'s `migrate` option
  converts a save written with a different layout. Also add
  `readWorldSaveHeader`, `worldSaveLayout` and a lossless JSON-safe document
  (`worldSaveToDocument` / `worldSaveFromDocument`).
- Reuse entity slots next-fit instead of last-freed-first. A destroyed entity's
  slot is reissued only after the allocator has swept past every other free
  slot, so a held stale handle no longer comes back to life after 32,768
  create-then-destroy cycles. A handle can now repeat only after about
  32,768 x (free slots) creations, or 32,768 when a single slot is free. Code
  that expected `create()` to return the most recently freed slot must not
  rely on slot order.
- Drop the `@phughesmcr/bitpool` dependency; entity occupancy now lives in a
  small internal allocator over `@phughesmcr/booleanarray`.
- Detect lifecycle calls from system hooks the same way in every runtime,
  replacing the `AsyncLocalStorage` path that only Deno, Node and Bun had.
  `init` and `destroy` hooks now receive a second argument, a
  `SystemHookContext` with `onReady()`, `destroyWorld()`,
  `destroySystem(system)` and `pending`. While the hook is pending these
  reject with `WorldStateError` instead of waiting on the hook itself, even
  after an `await`; once it settles they act like the world calls. Calling
  `world.onReady()`, `world.destroy()` or `world.systems.destroy()` directly
  is only rejected in the synchronous part of a hook. After an `await` the
  world cannot tell the hook is calling: on Deno, Node and Bun these calls no
  longer reject. A waiting `world.onReady()` is still released by teardown,
  but a hook that waits on its own system's destruction (directly or through
  a cycle) never settles. Use the hook context after an `await`. The first
  argument is still the world itself. Exports `SystemHook` and
  `SystemHookContext`.
- **Breaking:** remove `world.archetypes.queryEntities`. It walked archetype
  storage live, so destroying or moving the current entity swap-removed another
  one into its place and the loop skipped it (destroying each of 4 entities
  visited 2), and a move into a later matching archetype could visit an entity
  twice. Use `world.entities.query(q)` or `world.entities.queryList(q)`, which
  iterate a snapshot taken when they are called.
- **Breaking:** remove `world.archetypes.queryComponents`, a duplicate of
  `world.components.query`.
- **Breaking:** move `queryEntered` / `queryExited` from `world.archetypes` to
  `world.entities`.
- `world.entities.query(q)` and `world.entities.getActive()` return a separate
  pooled iterator per call instead of one shared cursor, so nested loops over
  the same query (or over `getActive()`, with any bounds) see every pair. A 4×4
  nested loop over 4 entities used to yield 4 pairs. An iterator returns to its
  pool when the loop finishes or breaks, so warm loops still allocate nothing;
  don't call `next()` on one after it reports `done`. `query()` iterates the
  query's retained result, so re-querying the same query after a mutation
  inside the loop still changes what the outer loop sees.
- **Breaking:** `world.entities.createWith(bundle)` and
  `createWithOrThrow(bundle)` fold into `create(bundle?)` and
  `createOrThrow(bundle?)`. Without a bundle they behave as before; with one
  they keep the all-or-nothing preflight (the bundle is validated before
  capacity is checked) and place the entity straight into its final archetype.
- **Breaking:** `EcsWorld.spawn`, `instantiate` and `instantiateMany` return
  `undefined` when the world is full instead of throwing `CapacityError`. The
  throwing forms are the new `spawnOrThrow`, `instantiateOrThrow` and
  `instantiateManyOrThrow`, matching `world.entities`. Invalid input (unknown
  names, tag values other than `true`, owner caps) still throws from both.
- **Breaking:** remove `createEcsWorldFromSchema(capacity, schema)` and
  `createEcsWorldWithSchema(config)`. Pass a precompiled schema to
  `createEcsWorld({ capacity, schema })` instead; unlike the removed helpers it
  also takes `relations`. `EcsWorldConfig` takes either `schema` or
  `components`/`tags`, not both, and the `EcsWorld` constructor no longer takes
  a second `definitions` argument.
- **Breaking:** remove the `world.archetypes` namespace and the
  `WorldArchetypeAPI` type. `world.archetypes.isEntityInRoot(e)` is now
  `world.entities.isEmpty(e)` (active and has no components).
  `world.archetypes.getEntityArchetype(e)`, which returned an opaque bitfield
  string, is removed.
- **Breaking:** remove `world.entities.isEntity`. It was a slot range check,
  not a liveness check; use `isActive`.
- Internal: remove the unexported `EntityManager.fromJSON` / `stringify` JSON
  format (superseded by world saves), `EntityManager.requireSlot` and the
  `EntityManagerSerialized` type.
- **Breaking (types):** `world.entities.toArray` is typed to take any
  `QueryEntityList` (it already accepted one at runtime), not only a
  `BorrowedEntityList`.
- Document that entity handle `0` is valid: compare optional results with
  `=== undefined`, never truthiness.
- Document that queries should be created once: a world keeps every query it
  has seen registered, and updates it on each refresh, until the world is
  destroyed.
- Each world has its own structural change clock, so structural changes in one
  world no longer make another world's retained query results rebuild.
- Internal: the archetype manager moves entities through one relocate step
  (single moves, batch moves, `set` and destroy). Its transition-edge graph,
  snapshot/restore and query membership are separate modules; query membership
  now lives under `src/query/`. A `Query` normalizes its spec once instead of
  twice. Remove dead entity-path archetype methods, `EntityResultSink`,
  `ArchetypeManager.init` / `getWindowOrigin`, and the ignored capacity argument
  of `createEntityArray`.

## 1.0.0-beta.2 — 2026-11-18

- Add `SystemSpec.argCount` (0 to 4). A system created with it forwards exactly
  that many arguments to its callback without allocating per call; missing
  arguments arrive as `undefined` and extras are dropped. Systems without it
  forward arguments exactly as before.
- Capture rollback state from owned rows only. Rollback no longer captures or
  reverts raw storage writes to slots that do not own the component; reads
  through ownership-checked APIs are unaffected.
- Entries in a `BorrowedEntityList`'s `slots` / `entities` past `count` may now
  hold stale values. They were already documented as invalid; read only the
  first `count` entries.
- Make rollback restore observationally neutral. After
  `restoreWorldRollbackPoint`, entity allocation order, `queryList` and
  `getOwners` iteration order, and entered / exited match a world that never
  speculated. Archetypes first registered during the speculative scope are
  dropped on restore.
- Report `queryEntered` / `queryExited` in first-touch order within the
  refresh window instead of archetype order. Code that depended on the old
  ordering should sort explicitly.
- Size archetype entity lists by population instead of world capacity. Many
  archetypes in a large world no longer cost about 1 MB each.
- Capture and restore rollback state with typed-array copies. At capacity
  65536, capture plus commit drops from about 15 ms to under 1 ms.
- Throw `TypeError` from `getActive` / `getActiveSnapshot` for non-integer
  bounds (including `NaN`) instead of a storage-layer error.
- Let `Query.compose` merge an `include` entry with an `all` or `any`
  entry for the same component under the same key; the `include` entry is
  dropped. The same component under different keys still throws `SpecError`.
- Mark data components changed when attached without a payload, matching the
  explicit-payload path (single, batch, bundle, and `createWith`).
- Keep an in-progress `getOwners` iteration intact across
  `applyCheckpoint`.
- Remove every staged component when a bundle spawn fails partway, so no
  ownership or sparse row outlives the rolled-back entity.
- Reject, rather than deadlock, a system hook that destroys a system whose
  destruction waits on that hook (including its own system). It rejects with
  `WorldStateError`; non-cyclic destroys from hooks still work. Detection needs
  the call to come from the hook: see the hook context entry under Unreleased.
- Make `world.systems.destroy` always return a promise. World-state failures
  now reject instead of throwing synchronously.
- Allow systems whose query has only `none` terms. The callback receives an
  empty components record and the matching entities.

## 1.0.0-beta.1 — 2026-10-05

Beta hardens the existing ECS surface. It introduces no new ECS features.

- Reject schema fields named `entity` or `slot`, which collide with proxy
  cursors. Rename those fields before upgrading.
- Initialize capped and dense data components with the same zero defaults,
  including attachment without a payload. Checkpoints now round-trip those
  capped defaults.
- Preflight spawn payloads and component caps before allocating an entity.
  Validation failures no longer publish phantom exit events, change revisions,
  or consume handle generations.
- Use `SlotIndex` bounds for `getActive` and `getActiveSnapshot`: inclusive
  start, exclusive end. Replace packed bounds with `entityIndex(handle)`;
  use `asSlotIndex(world.entities.capacity)` for the exclusive capacity bound.
- Require system readiness before invocation. Await `init()` or `onReady()`;
  `onReady()` includes pending late system initialization. Hooks retain entity
  mutation access, so `state === "initialized"` alone does not mean ready.
- Close registration and callbacks during world teardown. `destroy()` called
  during an in-flight `init()` waits for it, then tears down. Run all destroy
  hooks even if one fails. Concurrent world teardown rejects; concurrent
  individual system destruction runs its hook once. Destroy-hook failures leave
  the world in `error`.
- Make `world.destroy()` work from `error`: after a failed `init()` the failed
  system is unregistered, and teardown runs destroy hooks only for systems whose
  init completed. The world ends `destroyed` if all succeed, otherwise stays
  `error`. `systems.destroy(sys)` waits for that system's pending init and skips
  the destroy hook if init never ran; destroying a system while its late init
  is pending discards it, so a later init failure does not poison the world.
- Reject, rather than deadlock, lifecycle hooks that await `world.onReady()` or
  `world.destroy()`: they throw `WorldStateError` when the call is known to
  come from the hook (see the hook context entry under Unreleased). Do not
  await either from a hook.
- Attach `cause` to `WorldStateError` and other `MiskiError` subclasses. After
  a late init failure, `onReady()` and assert errors expose the root cause via
  `error.cause`, and `init()` rejects with the root cause when an init hook
  registers a failing system.
- Rethrow the `frame()` callback's own error instead of a generic "World has
  encountered an error".
- Make `queryEntered` / `queryExited` window-relative: entered means a member
  now but not at window start; exited means a member at window start but not
  now. Moving between archetypes that both match, remove-then-re-add within one
  window, and spawn-then-destroy within one refresh window report neither.
- Make bundle spawn (`createWith`, `createWithOrThrow`, `EcsWorld.spawn`)
  atomic; it no longer reports a false exit from the root archetype.
  `createWith` / `createWithOrThrow` validate the payload before checking
  capacity, so invalid bundles throw (`createWith(42)` throws `TypeError`) even
  on a full world. `EcsWorld.spawn` treats `undefined` tag values as absent.
- Throw `SpecError` from `Query.compose` when more than one input has a
  non-empty `any` group. It previously merged them into one OR, which was too
  permissive; fold the groups into a single `any` before composing.
- Update query membership incrementally after archetype moves, a large speedup
  with many archetypes and queries.
- Fix capped components: stray raw, proxy or `setAt` writes to non-owner slots
  no longer consume the cap or half-commit a later add (such data is discarded
  when the row is needed), and `getChanged` yields only owners.
- Always mark a component changed when it is added with a payload to a new
  owner, in dense and capped storage. Dense storage previously skipped the mark
  when values equalled zero or stale data.
- Clamp `maxEntities` above world capacity for storage sizing, avoiding huge
  allocations and `RangeError`. Fractional or `NaN` `maxEntities` or capacity
  throw the documented `TypeError`.
- Limit column types to `Int8Array`, `Uint8Array`, `Uint8ClampedArray`,
  `Int16Array`, `Uint16Array`, `Int32Array`, `Uint32Array`, `Float32Array` and
  `Float64Array`. `BigInt64Array`, `BigUint64Array` and `Float16Array` are now
  rejected at `Component` construction; `Float16Array` previously worked via
  `new Component`, so store such fields as `Float32Array`.
  `compileComponentSchema` accepts `Uint8ClampedArray`; existing schema hashes
  are unchanged.
- Align CI and release instructions with `master`, validate the alpha branch
  on push, and pin the Deno release toolchain to 2.9.7.
- Replace the unresolved Bun source-build task with Deno's standalone ESM
  browser bundle. Add clean package installation, consumer types, and real
  Chromium smoke checks before publishing.
- Split the publish workflow into an unprivileged verification job and a
  minimal OIDC publish job; require the tag to match `deno.json`, and require
  stable releases to be reachable from `master` (pre-releases may be tagged on
  any branch). Pin third-party actions to commit SHAs where resolvable and add
  job and subprocess timeouts.
- Type-check the `mod.ts` JSDoc examples (`deno task check:docs`) and keep the
  README install snippets in step with the package version.

Borrowed query/owner/change views remain valid only until mutation or refresh;
copy them with the snapshot helpers for retained use. `frame` callbacks are
synchronous: consume transition and changed windows before they return.
Checkpoints remain reusable and bound to one world. Rollback captures ECS
entity/component/transition state, permits one active scope, and consumes a
point on commit or restore; it does not undo system hooks or external effects.

## 1.0.0-alpha.3 — 2026-07-02

- Add atomic component bundles: `addBundle` on entities, plus `createWith` and
  `createWithOrThrow` to spawn an entity with its components in one archetype
  move.
- Add `readEntityDataInto` for zero-allocation reads into a reused object and
  `ComponentInstance.has` / `markChanged` ownership-guarded helpers.
- Accept `TValue` / `TStorage` generics on components so public writes can be
  narrower than the typed-array storage schema.
- Extend `Query` with non-filtering `include` components that systems can read
  without affecting membership.
- Expand the benchmark and GC-allocation suites and refresh the README
  performance figures.

## 1.0.0-alpha.2 — 2026-07-02

- Add `CapacityError` and `createOrThrow` for callers that prefer an exception
  to an `undefined` result when the world is full.
- Add `readEntityData`, a non-throwing read that returns `undefined` for
  inactive entities, non-owners, and tag components.
- Make `addToEntity` an upsert: ownership is unchanged and provided fields
  merge into the existing data.
- Make borrowed entity lists directly iterable.
- Export the `ComponentPartitions`, `SchemaValues`, `TypedArray` and
  `TypedArrayConstructor` types and tighten component partition and query
  constructor typing.

## 1.0.0-alpha.1 — 2026-06-20

First 1.0 pre-release. Rewrites the library around typed-array SoA storage and
dense, zero-allocation query iteration.

- Replace `defineSystem` with `new System` and `new Query`; type system and
  component definitions with keyed queries.
- Rework `World` lifecycle management (`init`, `refresh`, `destroy`) and
  system registration.
- Add dense `queryList` hot paths, batch archetype transitions, and query
  membership management; use typed `EntityArray` storage for entity handles.
- Improve error handling for component and entity management and export
  `NoComponentsFoundError`.
- Enforce a minimum world capacity of 8.
- Add the visual browser demo and benchmark suites, shared test fixtures, and
  CI validation.
