/// <reference lib="deno.ns" />

import { SharedPartitionedBuffer } from "@phughesmcr/partitionedbuffer";
import { Component, entityIndex, SpecError, World } from "../mod.ts";
import { assert, assertEquals, assertThrows } from "./helpers.ts";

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
