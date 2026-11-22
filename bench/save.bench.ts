/// <reference lib="deno.ns" />
// deno-lint-ignore-file no-top-level-await -- bench scripts are entry points that build their worlds at module load
/**
 * Save throughput for a mixed numeric layout: six element types (u8, u16, u32, i32, f16, f32) across 20K entities,
 * the shape of a game keyframe. Measures the numeric column gather that dominates `saveWorld`.
 */

import { Component, saveWorld, World } from "../mod.ts";

const ENTITIES = 20_000;

const body = new Component({
  name: "body",
  schema: { x: Float32Array, y: Float32Array, vx: Float32Array, vy: Float32Array },
});
const tile = new Component({ name: "tile", schema: { kind: Uint8Array, flags: Uint8Array, region: Uint16Array } });
const stats = new Component({ name: "stats", schema: { hp: Int32Array, seed: Uint32Array, age: Uint16Array } });
// Runtimes without Float16Array save f32 instead, so the bench still runs there (five types).
const F16 = typeof Float16Array !== "undefined" ? Float16Array : Float32Array;
const soft = new Component({ name: "soft", schema: { warmth: F16, wet: F16 } });

const world = new World({ capacity: ENTITIES, components: [body, tile, stats, soft] });
await world.init();
for (let i = 0; i < ENTITIES; i++) {
  const e = world.entities.create()!;
  world.components.add(body, e, { x: i, y: i * 0.5, vx: 1, vy: -1 });
  world.components.add(tile, e, { kind: i & 0xff, flags: i & 7, region: i & 0xffff });
  world.components.add(stats, e, { hp: i - 1000, seed: i * 2654435761 >>> 0, age: i & 0xfff });
  world.components.add(soft, e, { warmth: (i % 100) / 10, wet: 0.25 });
}

const target = new Uint8Array(saveWorld(world).byteLength + 1024);

Deno.bench("saveWorld: 20K entities, six numeric types", () => {
  saveWorld(world, target);
});
