/// <reference lib="deno.ns" />

import { createPartitionViews, SharedPartitionedBuffer } from "@phughesmcr/partitionedbuffer";
import {
  Component,
  createEcsWorld,
  entityIndex,
  loadWorld,
  saveWorld,
  SpecError,
  World,
  WorldRollbackScope,
} from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./helpers.ts";
import type { SharedStorageReport, SharedStorageRequest } from "./shared_storage_worker.ts";

const Position = new Component({ name: "sharedPosition", schema: { x: Float32Array } });

Deno.test({
  name: "sharedStorage backs columns with a SharedArrayBuffer",
  ignore: !SharedPartitionedBuffer.isSupported(),
  fn: async () => {
    const world = new World({ capacity: 16, components: [Position], sharedStorage: true });
    await world.init();
    const memory = world.sharedMemory;
    assert(memory !== null, "shared memory is present");
    assert(memory.buffer instanceof SharedArrayBuffer, "the buffer is a SharedArrayBuffer");
    assert(memory.layout.partitions.length > 0, "the layout names the columns");

    const entity = world.entities.createOrThrow();
    world.components.add(Position, entity, { x: 4 });
    const column = world.components.getInstanceOrThrow(Position).storage.partitions.x;
    assert(
      (column.buffer as ArrayBuffer | SharedArrayBuffer) === memory.buffer,
      "the column is a view of the shared buffer",
    );
    const slot = entityIndex(entity);
    column[slot] = 6;
    const again = new Float32Array(memory.buffer, column.byteOffset, column.length);
    assertEquals(again[slot], 6, "a second view of the same buffer sees the write");

    const plain = new World({ capacity: 16, components: [Position] });
    assert(plain.sharedMemory === null, "a default world does not share its columns");
    const plainColumn = plain.components.getInstanceOrThrow(Position).storage.partitions.x;
    assert(!(plainColumn.buffer instanceof SharedArrayBuffer), "the default column is not a SharedArrayBuffer");
  },
});

Deno.test("sharedStorage must be a boolean", () => {
  assertThrows(
    () => new World({ capacity: 16, components: [Position], sharedStorage: "yes" as never }),
    SpecError,
    "sharedStorage must be a boolean",
  );
});

const unsupported = !SharedPartitionedBuffer.isSupported();
const Capped = new Component({ name: "sharedCapped", schema: { v: Int32Array }, maxOwners: 2 });

/** A view of `partition.column` read straight from the shared buffer, not through the world's own column. */
function sharedView(world: World, partition: string, column: string): Float32Array | Int32Array {
  const memory = world.sharedMemory!;
  return createPartitionViews(memory.buffer, memory.layout, { includeSparse: true })[partition]![column] as
    | Float32Array
    | Int32Array;
}

Deno.test({
  name: "a worker reads and writes the shared columns",
  ignore: unsupported,
  fn: async () => {
    const world = new World({ capacity: 16, components: [Position, Capped], sharedStorage: true });
    await world.init();
    const entity = world.entities.createOrThrow();
    world.components.add(Position, entity, { x: 3 });
    world.components.add(Capped, entity, { v: 1 });
    const slot = entityIndex(entity);
    const memory = world.sharedMemory!;

    const worker = new Worker(new URL("./shared_storage_worker.ts", import.meta.url), { type: "module" });
    try {
      const report = await new Promise<SharedStorageReport>((resolve, reject) => {
        worker.onmessage = (event: MessageEvent<SharedStorageReport>) => resolve(event.data);
        worker.onerror = (event) => {
          event.preventDefault();
          reject(new Error(event.message));
        };
        const request: SharedStorageRequest = {
          buffer: memory.buffer,
          layout: memory.layout,
          partition: Position.name,
          column: "x",
          slot,
          write: 9,
        };
        worker.postMessage(request);
      });
      assertEquals(report.read, 3, "the worker sees the parent's write");
      assertEquals(report.densePartitions, [Position.name], "a capped (sparse) partition needs includeSparse");
      assertEquals(
        (world.components.getDataOrThrow(Position, entity) as { x: number }).x,
        9,
        "the parent sees the worker's write",
      );
    } finally {
      worker.terminate();
    }
  },
});

Deno.test({
  name: "includeSparse views a capped component's packed rows",
  ignore: unsupported,
  fn: async () => {
    const world = new World({ capacity: 16, components: [Capped], sharedStorage: true });
    await world.init();
    world.entities.createOrThrow();
    const second = world.entities.createOrThrow();
    world.components.add(Capped, second, { v: 7 });
    const rows = sharedView(world, Capped.name, "v");
    assertEquals(rows.length, 2, "a sparse view has maxOwners rows, not capacity");
    assert(Array.from(rows).includes(7), "the owner's value is in one of the packed rows");
  },
});

Deno.test({
  name: "save/load and rollback write into the shared columns in place",
  ignore: unsupported,
  fn: async () => {
    const world = new World({ capacity: 16, components: [Position], sharedStorage: true });
    await world.init();
    const entity = world.entities.createOrThrow();
    world.components.add(Position, entity, { x: 1 });
    const slot = entityIndex(entity);
    const view = sharedView(world, Position.name, "x");
    const buffer = world.sharedMemory!.buffer;

    const bytes = saveWorld(world);
    world.components.setData(Position, entity, { x: 5 });
    assertEquals(view[slot], 5, "a write is visible through the shared view");
    loadWorld(world, bytes);
    assertEquals(view[slot], 1, "loading a save writes the shared column");
    assert(world.sharedMemory!.buffer === buffer, "loading keeps the same SharedArrayBuffer");

    const scope = new WorldRollbackScope(world);
    world.components.setData(Position, entity, { x: 8 });
    assertEquals(view[slot], 8, "a write after the checkpoint is shared");
    scope.restore();
    assertEquals(view[slot], 1, "rollback restores the shared column");
    const column = world.components.getInstanceOrThrow(Position).storage.partitions.x;
    assert(
      (column.buffer as ArrayBuffer | SharedArrayBuffer) === buffer,
      "the column is still a view of the shared buffer",
    );
  },
});

Deno.test({
  name: "EcsWorld forwards sharedStorage",
  ignore: unsupported,
  fn: () => {
    const ecs = createEcsWorld({ capacity: 8, components: { Position: { x: Float32Array } }, sharedStorage: true });
    assert(ecs.world.sharedMemory !== null, "the typed world shares its columns");
    const plain = createEcsWorld({ capacity: 8, components: { Position: { x: Float32Array } } });
    assert(plain.world.sharedMemory === null, "the default typed world does not");
  },
});
