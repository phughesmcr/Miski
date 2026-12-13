/// <reference lib="deno.worker" />

/**
 * Worker for `shared_storage.test.ts`: builds views of the parent world's shared columns with `createPartitionViews`,
 * reads a value the parent wrote, then writes one back for the parent to read.
 */

import { type BufferLayout, createPartitionViews } from "@phughesmcr/partitionedbuffer";

/** What the parent sends: the shared memory, the column to touch, and the slot and value to write. */
export type SharedStorageRequest = {
  buffer: SharedArrayBuffer;
  layout: BufferLayout;
  partition: string;
  column: string;
  slot: number;
  write: number;
};

/** What the worker posts back. */
export type SharedStorageReport = {
  /** The value the worker read at the slot before writing. */
  read: number;
  /** Partition names `createPartitionViews` returned without `includeSparse`. */
  densePartitions: string[];
};

self.onmessage = (event: MessageEvent<SharedStorageRequest>) => {
  const { buffer, layout, partition, column, slot, write } = event.data;
  const views = createPartitionViews(buffer, layout);
  const values = views[partition]![column]!;
  const read = values[slot]!;
  values[slot] = write;
  const report: SharedStorageReport = { read, densePartitions: Object.keys(views) };
  self.postMessage(report);
};
