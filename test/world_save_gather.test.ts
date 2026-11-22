/// <reference lib="deno.ns" />

import { Component, saveWorld, World, worldSaveFromDocument, worldSaveToDocument } from "../mod.ts";
import { assertEquals } from "./helpers.ts";

// Every numeric element type, written with values at and around each type's edges, in non-slot owner order.
const HAS_F16 = typeof Float16Array !== "undefined";

// deno-lint-ignore explicit-function-return-type -- the inferred schema type is what the test reads back
function mixedComponent() {
  return new Component({
    name: "mixed",
    schema: {
      u8: Uint8Array,
      u16: Uint16Array,
      u32: Uint32Array,
      i32: Int32Array,
      f16: Float16Array,
      f32: Float32Array,
      i8: Int8Array,
      i16: Int16Array,
      f64: Float64Array,
      u8c: Uint8ClampedArray,
    },
  });
}

async function build(): Promise<World> {
  const mixed = mixedComponent();
  const world = new World({ capacity: 64, components: [mixed] });
  await world.init();
  const entities = [];
  for (let i = 0; i < 40; i++) entities.push(world.entities.create()!);
  // Add in reverse so owner order differs from slot order.
  for (let i = entities.length - 1; i >= 0; i--) {
    world.components.add(mixed, entities[i]!, {
      u8: (i * 37) & 0xff,
      u16: (i * 4099) & 0xffff,
      u32: (i * 2654435761) >>> 0,
      i32: (i & 1 ? -1 : 1) * i * 50_000_017 | 0,
      f16: Math.f16round(i * 1.37 - 20),
      f32: Math.fround(i * -3.25e7 + 0.1),
      i8: ((i * 11) << 24) >> 24,
      i16: ((i * 3001) << 16) >> 16,
      f64: i * Math.PI - 1e300 * (i & 1),
      u8c: (i * 9) & 0xff,
    });
  }
  return world;
}

// SHA-256 of the save, recorded from the single shared gather loop this test guards the per-type loops against.
const GOLDEN = "d67fc4304d4fdabb5e12305b95f800f37f04c58fc7cea7b25746e886afe85b60";

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test({
  name: "per-type numeric gather: saves stay byte-identical across every element type",
  ignore: !HAS_F16, // the golden hash covers the f16 layout
  fn: async () => {
    const world = await build();
    const bytes = saveWorld(world);
    // The image path copies whole columns instead of gathering; it must agree byte for byte.
    assertEquals(worldSaveFromDocument(worldSaveToDocument(bytes)), bytes, "image path agrees");
    // Warm every gather past the optimizer, then check it still writes the same bytes.
    for (let i = 0; i < 2000; i++) saveWorld(world);
    assertEquals(saveWorld(world), bytes, "optimized gathers agree");
    assertEquals(await sha256(bytes), GOLDEN, "matches the pre-specialisation save");
  },
});
