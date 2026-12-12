/// <reference lib="deno.ns" />

import { WordBlock } from "../src/quake-compat/mod.ts";
import { assert, assertEquals, assertStrictEquals, assertThrows } from "./helpers.ts";

Deno.test("WordBlock addresses words and keeps vec3s contiguous", () => {
  const block = new WordBlock(4, 8, [1, 5]);
  const row = block.row(2);
  row[3] = 11;
  assertEquals(block.ints[(2 * 8) + 3], 11, "a row word is the packed int at slot * words + index");
  row[1] = 0x3f800000; // float 1
  const floats = block.floatRow(2);
  assertEquals(floats[1], 1, "the float view aliases the same words");

  const vec = block.vec3(2, 1);
  assertEquals(vec.length, 3, "a vec3 is three floats");
  assertEquals(vec.byteLength, 12, "those floats are contiguous");
  vec[0] = 2;
  vec[1] = 3;
  vec[2] = 4;
  assertEquals(floats[1], 2, "vec3[0] is the float at the word offset");
  assertEquals(floats[2], 3, "vec3[1] is the next float");
  assertEquals(floats[3], 4, "vec3[2] is the float after that");
  assert(vec.buffer === block.floats.buffer, "the vec3 is a view of the block");
});

Deno.test("WordBlock views are stable across a write", () => {
  const block = new WordBlock(2, 4, [0]);
  const row = block.row(1);
  const floats = block.floatRow(1);
  const vec = block.vec3(1, 0);
  row[0] = 7;
  vec[1] = 8;
  assertStrictEquals(block.row(1), row, "the int view is the same object");
  assertStrictEquals(block.floatRow(1), floats, "the float view is the same object");
  assertStrictEquals(block.vec3(1, 0), vec, "the vec3 view is the same object");
  assertEquals(row[0], 7, "the write is still there");
  assertEquals(floats[1], 8, "the vec3 write is still there");
});

Deno.test("WordBlock rejects a vec3 that does not fit", () => {
  assertThrows(() => new WordBlock(1, 4, [2]), RangeError, "three words");
  assertThrows(() => new WordBlock(0, 4), RangeError, "capacity");
  const block = new WordBlock(1, 4, [0]);
  assertThrows(() => block.vec3(0, 1), RangeError, "not a declared vec3");
  assertThrows(() => block.row(1), RangeError, "outside");
});
