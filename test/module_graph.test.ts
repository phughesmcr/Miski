/// <reference lib="deno.ns" />

import constantsSource from "../src/constants.ts" with { type: "text" };
import archetypeSource from "../src/archetype/archetype.ts" with { type: "text" };
import { assertEquals } from "./helpers.ts";

type ForbiddenEdge = {
  source: string;
  file: string;
  importPattern: RegExp;
  reason: string;
};

const FORBIDDEN_EDGES: ForbiddenEdge[] = [
  {
    source: archetypeSource,
    file: "src/archetype/archetype.ts",
    importPattern:
      /@\/query\/(query|query-result|query-pool|query-iterators|query-membership|query-manager|query-cache)\.ts/,
    reason: "archetype storage must not depend on query runtime modules",
  },
  {
    source: constantsSource,
    file: "src/constants.ts",
    importPattern: /@\/utils\.ts|\.\/utils\.ts/,
    reason: "constants must not import utils (cycle risk)",
  },
];

function importsIn(source: string): string[] {
  return [...source.matchAll(/from ["']([^"']+)["']/g)].map((match) => match[1]!);
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await Array.fromAsync(Deno.readDir(dir));
  const files = entries.filter((entry) => entry.isFile && entry.name.endsWith(".ts")).map((entry) =>
    `${dir}/${entry.name}`
  );
  const nested = await Promise.all(
    entries.filter((entry) => entry.isDirectory).map((entry) => filesUnder(`${dir}/${entry.name}`)),
  );
  return files.concat(...nested);
}

Deno.test("core does not import quake-compat", async () => {
  const violations: string[] = [];
  const files = [...await filesUnder("src"), "mod.ts"];
  const texts = await Promise.all(files.map(async (file) => ({ file, text: await Deno.readTextFile(file) })));
  for (const { file, text } of texts) {
    if (file.startsWith("src/quake-compat/")) continue;
    if (text.includes("quake-compat")) violations.push(file);
  }
  const compat = await Deno.readTextFile("src/quake-compat/mod.ts");
  const imports = [...compat.matchAll(/from ["']([^"']+)["']/g)].map((match) => match[1]!);
  for (const specifier of imports) {
    // Importing the package by name could load a second, published `World` class beside the local one.
    if (specifier.startsWith("@phughesmcr/miski")) violations.push(`quake-compat imports ${specifier}`);
  }
  // Quake-compat is built on public features: everything it imports by path is something mod.ts exports.
  const core = await Deno.readTextFile("mod.ts");
  for (const specifier of imports) {
    if (specifier.startsWith("@/") && !core.includes(`from "${specifier}"`)) {
      violations.push(`quake-compat imports ${specifier}, which mod.ts does not export from`);
    }
  }
  const config = JSON.parse(await Deno.readTextFile("deno.json")) as { exports: Record<string, string> };
  if (config.exports["./quake-compat"] !== "./src/quake-compat/mod.ts") {
    violations.push("deno.json does not export ./quake-compat");
  }
  assertEquals(violations, [], "quake-compat must stay out of core");
});

Deno.test("module graph forbids known coupling edges", () => {
  const violations: string[] = [];

  for (const edge of FORBIDDEN_EDGES) {
    for (const importPath of importsIn(edge.source)) {
      if (edge.importPattern.test(importPath)) {
        violations.push(`${edge.file} imports ${importPath}: ${edge.reason}`);
      }
    }
  }

  assertEquals(violations, [], "module graph violations");
});
