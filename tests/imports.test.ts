// Keeps the satellite's modules apart: which may import which, and only through
// their index.ts. Test files may import anything.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../assets/satellite/", import.meta.url));

const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  protocol: [],
  physics: [],
  satellite: ["physics", "protocol"],
  ground: ["physics", "protocol"],
  mission: ["ground", "physics", "protocol", "satellite"],
  ui: ["mission", "protocol"],
};

const sources = readdirSync(ROOT, { recursive: true })
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
  .toSorted();

const stripComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

// Every import form ends in a quoted specifier after `from`, `import` or `import(`.
const importsOf = (file: string): string[] =>
  Array.from(
    stripComments(readFileSync(path.join(ROOT, file), "utf8")).matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g),
    (match) => match[1] ?? "",
  );

// What is wrong with an import, or null.
const problemWith = (file: string, specifier: string): string | null => {
  const from = file.split(path.sep)[0] ?? "";
  if (!specifier.startsWith(".")) return "only relative imports are allowed";
  const target = path.normalize(path.join(path.dirname(file), specifier));
  const [to = "", ...rest] = target.split(path.sep);
  if (to === from) return null;
  const allowed = ALLOWED[from];
  if (allowed === undefined || !allowed.includes(to)) return `${from} may not import ${to}`;
  return rest.join("/") === "index.ts" ? null : `import ${to}/index.ts instead`;
};

describe("satellite module imports", () => {
  it("finds a known folder for every source file", () => {
    assert.deepEqual(
      [...new Set(sources.map((file) => file.split(path.sep)[0] ?? ""))].toSorted(),
      Object.keys(ALLOWED).toSorted(),
    );
  });

  for (const file of sources) {
    it(`${file} stays within its module's limits`, () => {
      const problems = importsOf(file).map((specifier) => [specifier, problemWith(file, specifier)] as const);
      assert.deepEqual(
        problems.filter(([, problem]) => problem !== null),
        [],
      );
    });
  }

  it("the flight software cannot see the hardware, which knows about faults", () => {
    const fsw = path.join("satellite", "flightSoftware.ts");
    const targets = importsOf(fsw).map((specifier) => path.normalize(path.join(path.dirname(fsw), specifier)));
    assert.ok(
      !targets.some(
        (target) => target === path.join("satellite", "hardware.ts") || target === path.join("satellite", "hardware"),
      ),
    );
  });
});
