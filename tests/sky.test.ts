// Tests for static/sky.js: restoring and saving the CSS star twinkle clock
// across page loads, reduced motion, and blocked site storage.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";

const SKY_SOURCE = readFileSync(new URL("../static/sky.js", import.meta.url), "utf8");

type SkyOptions = {
  readonly saved?: string | null;
  readonly playedMs?: number | undefined;
  readonly storageThrows?: boolean;
};

type SkyRun = {
  readonly properties: Map<string, string>;
  readonly store: Map<string, string>;
  readonly triggerPagehide: () => void;
};

const runSky = ({ saved = null, playedMs, storageThrows = false }: SkyOptions = {}): SkyRun => {
  const store = new Map<string, string>();
  if (saved !== null) store.set("twinkle-seconds", saved);
  const properties = new Map<string, string>();
  const listeners = new Map<string, (() => void)[]>();

  const context: Record<string, unknown> = {
    Number,
    String,
    localStorage: {
      getItem: (key: string): string | null => {
        if (storageThrows) throw new Error("storage blocked");
        return store.get(key) ?? null;
      },
      setItem: (key: string, value: unknown): void => {
        if (storageThrows) throw new Error("storage blocked");
        store.set(key, String(value));
      },
    },
    document: {
      documentElement: {
        style: {
          setProperty: (name: string, value: string): void => {
            properties.set(name, value);
          },
        },
      },
      querySelector: (selector: string) => {
        if (selector !== ".stars__layer") return null;
        return {
          getAnimations: () => (playedMs === undefined ? [] : [{ currentTime: playedMs }]),
        };
      },
    },
    addEventListener: (type: string, fn: () => void): void => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };

  vm.runInNewContext(SKY_SOURCE, context, { filename: "static/sky.js" });

  return {
    properties,
    store,
    triggerPagehide: () => {
      for (const fn of listeners.get("pagehide") ?? []) fn();
    },
  };
};

describe("background star clock (static/sky.js)", () => {
  it("starts at 0 seconds when nothing is saved", () => {
    const { properties } = runSky();
    assert.equal(properties.get("--twinkle-seconds"), "0");
  });

  it("resumes from a valid saved value", () => {
    const { properties } = runSky({ saved: "12.345" });
    assert.equal(properties.get("--twinkle-seconds"), "12.345");
  });

  for (const bad of ["not-a-number", "-5", "NaN", "Infinity", ""]) {
    it(`falls back to 0 for malformed saved value ${JSON.stringify(bad)}`, () => {
      const { properties } = runSky({ saved: bad });
      assert.equal(properties.get("--twinkle-seconds"), "0");
    });
  }

  it("accumulates elapsed animation time on pagehide", () => {
    const { store, triggerPagehide } = runSky({ saved: "10.5", playedMs: 2250 });
    triggerPagehide();
    assert.equal(store.get("twinkle-seconds"), "12.750");
  });

  it("leaves saved time untouched when no CSS animation is running (reduced motion)", () => {
    const { store, triggerPagehide } = runSky({ saved: "7.250", playedMs: undefined });
    triggerPagehide();
    assert.equal(store.get("twinkle-seconds"), "7.250");
  });

  it("handles blocked storage without throwing", () => {
    const { properties, triggerPagehide } = runSky({ playedMs: 1000, storageThrows: true });
    assert.equal(properties.get("--twinkle-seconds"), "0");
    assert.doesNotThrow(triggerPagehide);
  });
});
