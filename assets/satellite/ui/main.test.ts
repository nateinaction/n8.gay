// Tests for assets/satellite/ui/main.ts: DOM updates, controls, messaging,
// reduced-motion behavior, focus management, and localStorage persistence.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FAULT_NAMES, FAULTS, type Fault } from "../mission/index.ts";
import { type Fix, ORBIT_NAMES, POINTINGS } from "../protocol/index.ts";
import { READOUT_FIELDS } from "./format.ts";

const FIX_NAMES: readonly Fix[] = FAULT_NAMES.map((name) => FAULTS[name].fix);

let nextModuleCase = 0;

type FakeElement = {
  readonly dataset: Record<string, string | undefined>;
  value: string;
  inert: boolean;
  hidden: boolean;
  open: boolean;
  textContent: string;
  parentNode: FakeElement | null;
  focusCount: number;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, val: string) => void;
  addEventListener: (type: string, fn: () => void) => void;
  click: () => void;
  focus: () => void;
  append: (child: FakeElement) => void;
  contains: (node: FakeElement | null) => boolean;
  readonly children: FakeElement[];
};

type FakeDocument = {
  activeElement: FakeElement | null;
  querySelector: (selector: string) => FakeElement | null;
  querySelectorAll: (selector: string) => FakeElement[];
};

type ElementInit = {
  readonly dataset?: Readonly<Record<string, string>>;
  readonly value?: string;
  readonly inert?: boolean;
  readonly hidden?: boolean;
  readonly open?: boolean;
};

// Minimal fake DOM element matching the API surface main.ts reads and writes.
const createElement = (
  doc: FakeDocument,
  { dataset = {}, value = "", inert = false, hidden = false, open = true }: ElementInit = {},
): FakeElement => {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, (() => void)[]>();
  const children: FakeElement[] = [];
  const el: FakeElement = {
    dataset: { ...dataset },
    value,
    inert,
    hidden,
    open,
    textContent: "",
    parentNode: null,
    focusCount: 0,
    getAttribute: (name) => attrs.get(name) ?? null,
    setAttribute: (name, val) => {
      attrs.set(name, val);
    },
    addEventListener: (type, fn) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    click: () => {
      for (const fn of listeners.get("click") ?? []) fn();
    },
    focus: () => {
      el.focusCount += 1;
      doc.activeElement = el;
    },
    append: (child) => {
      if (child.parentNode !== null && child.parentNode !== el) {
        const old = child.parentNode.children;
        const idx = old.indexOf(child);
        if (idx >= 0) old.splice(idx, 1);
      }
      child.parentNode = el;
      if (!children.includes(child)) children.push(child);
    },
    contains: (node) => {
      if (node === el) return true;
      for (const child of children) {
        if (child.contains(node)) return true;
      }
      return false;
    },
    children,
  };
  return el;
};

type FakeStorage = {
  readonly store: Map<string, string>;
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
};

const createStorage = ({
  initial = {},
  throws = false,
}: {
  readonly initial?: Readonly<Record<string, string>>;
  readonly throws?: boolean;
} = {}): FakeStorage => {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getItem: (key) => {
      if (throws) throw new Error("storage blocked");
      return store.get(key) ?? null;
    },
    setItem: (key, value) => {
      if (throws) throw new Error("storage blocked");
      store.set(key, value);
    },
  };
};

type HarnessOptions = {
  readonly reducedMotion?: boolean;
  readonly initialStorage?: Readonly<Record<string, string>>;
  readonly storageThrows?: boolean;
  readonly omitSelector?: string | null;
  readonly random?: number | null;
  readonly spoil?: (harness: Harness) => void;
};

const createHarness = ({
  reducedMotion = false,
  initialStorage = {},
  storageThrows = false,
  omitSelector = null,
  random = null,
}: HarnessOptions = {}) => {
  const doc: FakeDocument = {
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const craft = createElement(doc);
  const far = createElement(doc);
  const near = createElement(doc);
  near.append(craft);
  const rings = [createElement(doc), createElement(doc)];
  const panel = createElement(doc);
  const fields = READOUT_FIELDS.map((field) => createElement(doc, { dataset: { field } }));
  const controls = createElement(doc, { hidden: true, open: true });
  const flightPanel = createElement(doc, { inert: false });
  const repairPanel = createElement(doc, { inert: true });
  const choices = [
    ...POINTINGS.map((value) => createElement(doc, { dataset: { command: "pointing" }, value })),
    ...ORBIT_NAMES.map((value) => createElement(doc, { dataset: { command: "orbit" }, value })),
  ];
  for (const button of choices) flightPanel.append(button);
  const unload = createElement(doc);
  const fault = createElement(doc);
  flightPanel.append(unload);
  flightPanel.append(fault);
  const fixes = FIX_NAMES.map((fix) => createElement(doc, { dataset: { fix } }));
  for (const button of fixes) repairPanel.append(button);
  const message = createElement(doc);

  const single = new Map<string, FakeElement>([
    [".spacecraft", craft],
    [".orbit__far", far],
    [".orbit__near", near],
    [".telemetry", panel],
    [".controls", controls],
    [".controls__unload", unload],
    [".controls__fault", fault],
    [".controls__panel--flight", flightPanel],
    [".controls__panel--repair", repairPanel],
    [".controls__message", message],
  ]);
  if (omitSelector !== null) single.delete(omitSelector);

  const multi = new Map<string, FakeElement[]>([
    [".orbit__ring", rings],
    [".telemetry [data-field]", fields],
    [".controls [data-command]", choices],
    [".controls [data-fix]", fixes],
  ]);

  doc.querySelector = (selector) => single.get(selector) ?? null;
  doc.querySelectorAll = (selector) => multi.get(selector) ?? [];

  const mediaListeners: (() => void)[] = [];
  const media = {
    matches: reducedMotion,
    addEventListener: (type: string, fn: () => void) => {
      if (type === "change") mediaListeners.push(fn);
    },
  };

  const windowListeners = new Map<string, (() => void)[]>();
  let rafQueue: ((now: number) => void)[] = [];
  let nowMs = 0;

  const storage = createStorage({ initial: initialStorage, throws: storageThrows });

  const advanceFrames = (count: number, dtMs = 50): void => {
    for (let i = 0; i < count; i += 1) {
      const pending = rafQueue;
      rafQueue = [];
      nowMs += dtMs;
      for (const cb of pending) cb(nowMs);
    }
  };

  const triggerPagehide = (): void => {
    for (const fn of windowListeners.get("pagehide") ?? []) fn();
  };

  const setReducedMotion = (matches: boolean): void => {
    media.matches = matches;
    for (const fn of mediaListeners) fn();
  };

  // The simulation's state, read the way a reload would: through storage.
  const savedState = (): {
    readonly angle: number;
    readonly jets: -1 | 0 | 1;
    readonly fault: Fault | null;
  } => {
    triggerPagehide();
    const raw: unknown = JSON.parse(storage.store.get("satellite")!);
    assert.ok(typeof raw === "object" && raw !== null);
    const motion: unknown = Reflect.get(raw, "motion");
    const flight: unknown = Reflect.get(raw, "flight");
    const trouble: unknown = Reflect.get(raw, "trouble");
    assert.ok(typeof motion === "object" && motion !== null);
    assert.ok(typeof flight === "object" && flight !== null);
    assert.ok(typeof trouble === "object" && trouble !== null);
    const angle: unknown = Reflect.get(motion, "angle");
    const jets: unknown = Reflect.get(flight, "jets");
    const fault: unknown = Reflect.get(trouble, "fault");
    assert.ok(typeof angle === "number");
    assert.ok(jets === -1 || jets === 0 || jets === 1);
    assert.ok(fault === null || FAULT_NAMES.some((name) => name === fault));
    return {
      angle,
      jets,
      fault: fault === null ? null : FAULT_NAMES.find((name) => name === fault)!,
    };
  };

  const readout = (): Record<string, string> =>
    Object.fromEntries(fields.map((f) => [f.dataset["field"]!, f.textContent]));
  const choiceButton = (cmd: string, value: string): FakeElement =>
    choices.find((b) => b.dataset["command"] === cmd && b.value === value)!;
  const fixButton = (fix: Fix): FakeElement => fixes.find((b) => b.dataset["fix"] === fix)!;

  return {
    doc,
    craft,
    far,
    near,
    rings,
    panel,
    fields,
    controls,
    flightPanel,
    repairPanel,
    choices,
    unload,
    fault,
    fixes,
    message,
    storage,
    media,
    advanceFrames,
    triggerPagehide,
    setReducedMotion,
    savedState,
    readout,
    choiceButton,
    fixButton,
    install: () => {
      const keys = ["document", "localStorage", "matchMedia", "requestAnimationFrame", "addEventListener"] as const;
      const saved: Record<string, unknown> = Object.fromEntries(keys.map((key) => [key, Reflect.get(globalThis, key)]));
      const savedRandom = Math.random;
      if (random !== null) Math.random = () => random;
      Reflect.set(globalThis, "document", doc);
      Reflect.set(globalThis, "localStorage", storage);
      Reflect.set(globalThis, "matchMedia", () => media);
      Reflect.set(globalThis, "requestAnimationFrame", (cb: (now: number) => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
      Reflect.set(globalThis, "addEventListener", (type: string, fn: () => void) => {
        const list = windowListeners.get(type) ?? [];
        list.push(fn);
        windowListeners.set(type, list);
      });
      return () => {
        Math.random = savedRandom;
        for (const [key, val] of Object.entries(saved)) {
          if (val === undefined) Reflect.deleteProperty(globalThis, key);
          else Reflect.set(globalThis, key, val);
        }
      };
    },
  };
};

type Harness = ReturnType<typeof createHarness>;

const boot = async (options?: HarnessOptions): Promise<Harness & { readonly cleanup: () => void }> => {
  const harness = createHarness(options);
  options?.spoil?.(harness);
  const restoreGlobals = harness.install();
  nextModuleCase += 1;
  try {
    await import(`./main.ts?case=${nextModuleCase}`);
  } catch (error) {
    restoreGlobals();
    throw error;
  }
  return { ...harness, cleanup: restoreGlobals };
};

// What Math.random() gives for the page to start with each of these faults.
const SEEDS = { stoppedWheel: 0, deadRadio: 0.1, stuckJet: 0.3, hungComputer: 0.8 };

describe("satellite page controller (main.ts)", () => {
  it("places the spacecraft, reveals controls, and renders initial readout", async () => {
    const h = await boot();
    try {
      assert.equal(h.craft.dataset["placed"], "");
      assert.equal(h.controls.hidden, false);
      assert.match(h.craft.getAttribute("transform")!, /^translate\([^)]+\) rotate\([^)]+\)$/);
      assert.equal(h.craft.dataset["engine"], "off");
      assert.equal(h.craft.dataset["jets"], "off");
      for (const ring of h.rings) assert.match(ring.getAttribute("d")!, /^M.+Z$/);

      const values = h.readout();
      assert.equal(values["orbit"], "1");
      assert.equal(values["status"], "Nominal");
      assert.equal(values["signal"], "Locked");
      assert.equal(h.panel.dataset["signal"], "Locked");
      assert.equal(h.choiceButton("pointing", "sun").getAttribute("aria-pressed"), "true");
      assert.equal(h.choiceButton("orbit", "middle").getAttribute("aria-pressed"), "true");
      assert.equal(h.choiceButton("orbit", "high").getAttribute("aria-pressed"), "false");
    } finally {
      h.cleanup();
    }
  });

  it("handles flight commands, animation frames, and wheel unload feedback", async () => {
    const h = await boot();
    try {
      h.choiceButton("orbit", "high").click();
      assert.equal(h.message.textContent, "Command received.");
      assert.equal(h.choiceButton("orbit", "high").getAttribute("aria-pressed"), "true");

      // Advance frames until the burn fires (50 ms/frame, max 200 frames = 10 s).
      let sawBurn = false;
      for (let i = 0; i < 200; i += 1) {
        h.advanceFrames(1, 50);
        if (h.craft.dataset["engine"] === "on") {
          sawBurn = true;
          break;
        }
      }
      assert.ok(sawBurn, "expected engine plume during orbit change");
    } finally {
      h.cleanup();
    }

    const r = await boot({ reducedMotion: true });
    try {
      r.unload.click();
      assert.equal(r.message.textContent, "Command received.");
      r.unload.click();
      assert.equal(r.message.textContent, "The wheels are already unloaded.");
    } finally {
      r.cleanup();
    }
  });

  it("announces out-of-signal queuing and later command delivery", async () => {
    const h = await boot();
    try {
      // Advance frames until behind the planet (signal lost).
      for (let i = 0; i < 400 && h.readout()["signal"] !== "Lost"; i += 1) {
        h.advanceFrames(1, 50);
      }
      assert.equal(h.readout()["signal"], "Lost");
      assert.equal(h.craft.parentNode, h.far);

      h.choiceButton("pointing", "planet").click();
      assert.equal(h.message.textContent, "No signal. The command will go out when the satellite is back in view.");

      // Advance until signal returns and the queued command is delivered.
      for (let i = 0; i < 400 && h.message.textContent !== "Signal is back. Command received."; i += 1) {
        h.advanceFrames(1, 50);
      }
      assert.equal(h.message.textContent, "Signal is back. Command received.");
    } finally {
      h.cleanup();
    }
  });

  for (const [name, random] of Object.entries(SEEDS)) {
    it(`swaps panels and focus for ${name}, and answers wrong and right fixes`, async () => {
      const h = await boot({ random, reducedMotion: true });
      try {
        assert.equal(h.readout()["next"], "Paused");
        h.doc.activeElement = h.fault;
        h.fault.click();

        assert.equal(h.flightPanel.inert, true);
        assert.equal(h.repairPanel.inert, false);
        assert.equal(h.repairPanel.focusCount, 1);
        assert.equal(h.doc.activeElement, h.repairPanel);
        assert.equal(
          h.message.textContent,
          "Something is wrong. Read the telemetry, watch the satellite, then pick a fix.",
        );

        // Flight orders and duplicate fault requests are rejected during a fault.
        h.choiceButton("orbit", "high").click();
        assert.equal(h.message.textContent, "The satellite is not taking orders. Fix the fault first.");
        h.fault.click();
        assert.equal(h.message.textContent, "One fault at a time. Fix this one first.");

        const activeFault = h.savedState().fault!;
        assert.equal(activeFault, name);
        // Neither of these two can report that anything is wrong.
        const isUnreported = activeFault === "hungComputer" || activeFault === "deadRadio";
        assert.equal(h.readout()["status"], isUnreported ? "Nominal" : "Safe mode");
        const rightFix = FAULTS[activeFault].fix;
        const wrongFix = FIX_NAMES.find((name) => name !== rightFix)!;

        h.fixButton(wrongFix).click();
        assert.equal(h.message.textContent, `That was not it. Hint: ${FAULTS[activeFault].hint}.`);

        h.fixButton(rightFix).click();
        assert.match(
          h.message.textContent,
          new RegExp(`^Fixed: ${FAULTS[activeFault].cause}\\. It took \\d+ s\\. Faults fixed so far: 1\\.$`),
        );
        assert.equal(h.flightPanel.inert, false);
        assert.equal(h.repairPanel.inert, true);
        assert.equal(h.readout()["status"], "Nominal");
      } finally {
        h.cleanup();
      }
    });
  }

  it("rejects overlapping fix attempts while a fix is still running", async () => {
    const h = await boot();
    try {
      h.fault.click();
      for (let i = 0; i < 400 && h.repairPanel.inert; i += 1) {
        h.advanceFrames(1, 50);
      }
      assert.equal(h.repairPanel.inert, false);
      h.fixButton("reboot").click();
      h.fixButton("switchRadio").click();
      assert.equal(h.message.textContent, "Still trying the last fix.");
    } finally {
      h.cleanup();
    }
  });

  it("persists state on pagehide, restores on reload, and survives blocked storage", async () => {
    const first = await boot({ reducedMotion: true });
    let savedText: string | undefined;
    try {
      first.choiceButton("orbit", "high").click();
      first.triggerPagehide();
      savedText = first.storage.store.get("satellite");
      assert.equal(typeof savedText, "string");
    } finally {
      first.cleanup();
    }

    const second = await boot({ reducedMotion: true, initialStorage: { satellite: savedText! } });
    try {
      assert.equal(second.choiceButton("orbit", "high").getAttribute("aria-pressed"), "true");
    } finally {
      second.cleanup();
    }

    const blocked = await boot({ storageThrows: true });
    try {
      assert.equal(blocked.readout()["status"], "Nominal");
      assert.doesNotThrow(() => blocked.triggerPagehide());
    } finally {
      blocked.cleanup();
    }
  });

  it("ignores the time a background tab spent without frames", async () => {
    const h = await boot();
    try {
      h.advanceFrames(1);
      const before = h.savedState().angle;
      h.advanceFrames(1, 60_000);
      const moved = h.savedState().angle - before;
      assert.ok(moved > 0 && moved < 5, `moved ${moved} degrees in one frame`);
    } finally {
      h.cleanup();
    }
  });

  it("stops and starts moving with the visitor's motion preference", async () => {
    const h = await boot();
    try {
      h.setReducedMotion(true);
      h.advanceFrames(2);
      assert.equal(h.readout()["next"], "Paused");
      const still = h.craft.getAttribute("transform");
      h.advanceFrames(20);
      assert.equal(h.craft.getAttribute("transform"), still);

      h.setReducedMotion(false);
      h.advanceFrames(20);
      assert.notEqual(h.craft.getAttribute("transform"), still);
      assert.notEqual(h.readout()["next"], "Paused");
    } finally {
      h.cleanup();
    }
  });

  it("fires the jets on the side the simulation says", async () => {
    const h = await boot();
    try {
      const seen = new Set<string>();
      h.choiceButton("pointing", "planet").click();
      const sideFor = { "-1": "left", 0: "off", 1: "right" } as const;
      for (let i = 0; i < 400; i += 1) {
        h.advanceFrames(1, 10);
        const side = sideFor[h.savedState().jets];
        assert.equal(h.craft.dataset["jets"], side);
        seen.add(side);
      }
      assert.deepEqual([...seen].toSorted(), ["left", "off", "right"]);
    } finally {
      h.cleanup();
    }
  });

  it("redraws both rings when the orbit changes", async () => {
    const h = await boot({ reducedMotion: true });
    try {
      const before = h.rings[0]!.getAttribute("d");
      h.choiceButton("orbit", "low").click();
      const after = h.rings[0]!.getAttribute("d");
      assert.notEqual(after, before);
      assert.equal(h.rings[1]!.getAttribute("d"), after);
    } finally {
      h.cleanup();
    }
  });

  it("leaves focus alone when it was not in the panel that closes", async () => {
    const h = await boot({ reducedMotion: true });
    try {
      h.fault.click();
      assert.equal(h.repairPanel.inert, false);
      assert.equal(h.repairPanel.focusCount, 0);
    } finally {
      h.cleanup();
    }
  });

  it("fails loudly if a required page element is missing", async () => {
    await assert.rejects(
      () => boot({ omitSelector: ".spacecraft" }),
      /satellite: \.spacecraft is missing from the page/,
    );
  });
});

describe("a page that does not match the script", () => {
  const cases: Readonly<Record<string, (h: Harness) => void>> = {
    "a telemetry field": (h) => {
      h.fields[0]!.dataset["field"] = "speed";
    },
    "a command": (h) => {
      h.choices[0]!.dataset["command"] = "launch";
    },
    "a command's value": (h) => {
      h.choices[0]!.value = "moon";
    },
    "a fix": (h) => {
      h.fixes[0]!.dataset["fix"] = "kick";
    },
  };
  for (const [name, spoil] of Object.entries(cases)) {
    it(`fails loudly for ${name} it does not know`, async () => {
      await assert.rejects(() => boot({ spoil }), /satellite: the page has an unknown value/);
    });
  }
});

const isBroken = (h: Harness): boolean => !h.repairPanel.inert;

describe("when faults start by themselves", () => {
  const FRAME_MS = 50;
  // A fault that is due still waits for quiet flight with a signal.
  const MAX_WAIT_SECONDS = 120;

  const fly = (h: Harness, seconds: number): void => h.advanceFrames(Math.round((seconds * 1000) / FRAME_MS), FRAME_MS);
  const waitForFault = (h: Harness): Fault => {
    for (let i = 0; i < MAX_WAIT_SECONDS && !isBroken(h); i += 1) fly(h, 1);
    assert.ok(isBroken(h), `no fault within ${MAX_WAIT_SECONDS} s of when it was due`);
    return h.savedState().fault!;
  };

  it("never do before the visitor sends a command", async () => {
    const h = await boot({ random: 0 });
    try {
      fly(h, 300);
      assert.ok(!isBroken(h));
    } finally {
      h.cleanup();
    }
  });

  it("come some time after a command", async () => {
    const h = await boot({ random: 0 });
    try {
      h.choiceButton("pointing", "planet").click();
      fly(h, 49);
      assert.ok(!isBroken(h));
      waitForFault(h);
      assert.match(h.message.textContent, /^Something is wrong\./);
    } finally {
      h.cleanup();
    }
  });

  const firstFaultFor = async (random: number): Promise<Fault> => {
    const h = await boot({ random });
    try {
      h.fault.click();
      return waitForFault(h);
    } finally {
      h.cleanup();
    }
  };

  it("depend on the seed the page picks", async () => {
    const seen = new Set([await firstFaultFor(0), await firstFaultFor(0.3), await firstFaultFor(0.6)]);
    assert.ok(seen.size > 1, `always ${[...seen].join()}`);
  });

  it("shows a stuck jet on the spacecraft during a stuckJet fault", async () => {
    const h = await boot({ random: 0.3, reducedMotion: true });
    try {
      h.fault.click();
      assert.equal(h.savedState().fault, "stuckJet");
      assert.equal(h.craft.dataset["jets"], "stuck");
    } finally {
      h.cleanup();
    }
  });

  it("says something is wrong only once the ground station can tell", async () => {
    const h = await boot({ random: SEEDS.hungComputer });
    try {
      h.advanceFrames(2);
      h.fault.click();
      fly(h, 1);
      assert.equal(h.savedState().fault, "hungComputer");
      assert.ok(!isBroken(h));
      assert.equal(h.message.textContent, "A fault is on its way.");
      h.fixButton("reboot").click();
      assert.equal(h.message.textContent, "Nothing is broken right now.");
      fly(h, 1);
      assert.ok(isBroken(h));
      assert.match(h.message.textContent, /^Something is wrong\./);
    } finally {
      h.cleanup();
    }
  });

  it("gets no answer from a dead radio, though the fix gets through", async () => {
    const h = await boot({ random: SEEDS.deadRadio });
    try {
      h.advanceFrames(2);
      h.fault.click();
      fly(h, 3);
      assert.equal(h.readout()["signal"], "Lost");
      h.fixButton("switchRadio").click();
      assert.equal(h.message.textContent, "Command sent, but the satellite did not answer.");
      fly(h, 3);
      assert.match(h.message.textContent, /^Fixed: the main radio had died\./);
      assert.equal(h.readout()["signal"], "Locked");
    } finally {
      h.cleanup();
    }
  });

  it("says the satellite did not answer when a queued fix goes out to a dead radio", async () => {
    const h = await boot({ random: SEEDS.deadRadio });
    try {
      h.advanceFrames(2);
      h.fault.click();
      fly(h, 3);
      assert.equal(h.readout()["next"], "Unknown");
      // Fly until the predicted orbit is behind the planet, so the fix must wait.
      for (let i = 0; i < 600 && h.readout()["next"] === "Unknown"; i += 1) h.advanceFrames(1, FRAME_MS);
      assert.notEqual(h.readout()["next"], "Unknown");
      h.fixButton("switchRadio").click();
      assert.equal(h.message.textContent, "No signal. The command will go out when the satellite is back in view.");
      // Once it emerges, the command goes out, still with no answer from the dead transmitter.
      for (let i = 0; i < 200 && h.message.textContent.startsWith("No signal."); i += 1) h.advanceFrames(1, FRAME_MS);
      assert.equal(h.message.textContent, "Command sent, but the satellite did not answer.");
      fly(h, 3);
      assert.match(h.message.textContent, /^Fixed: the main radio had died\./);
      assert.equal(h.readout()["signal"], "Locked");
    } finally {
      h.cleanup();
    }
  });

  it("keeps the fixes up while the satellite recovers, and says why", async () => {
    const h = await boot({ random: SEEDS.stuckJet });
    try {
      h.advanceFrames(2);
      h.fault.click();
      fly(h, 3);
      h.fixButton("closeValves").click();
      for (let i = 0; i < 100 && !h.message.textContent.startsWith("Fixed"); i += 1) h.advanceFrames(1);
      assert.ok(isBroken(h));
      h.fixButton("reboot").click();
      assert.equal(h.message.textContent, "That is fixed. The satellite is still recovering.");
      h.fault.click();
      assert.equal(h.message.textContent, "That is fixed. The satellite is still recovering.");
      fly(h, 10);
      assert.ok(!isBroken(h));
      assert.equal(h.readout()["status"], "Nominal");
    } finally {
      h.cleanup();
    }
  });

  for (const [fault, random] of Object.entries(SEEDS)) {
    it(`shows ${fault} and its repair with reduced motion, where nothing moves by itself`, async () => {
      const h = await boot({ random, reducedMotion: true });
      try {
        h.fault.click();
        assert.equal(h.savedState().fault, fault);
        assert.ok(isBroken(h));
        assert.match(h.message.textContent, /^Something is wrong\./);
        h.fixButton(FAULTS[h.savedState().fault!].fix).click();
        assert.match(h.message.textContent, /^Fixed: /);
        assert.ok(!isBroken(h));
        assert.equal(h.readout()["signal"], "Locked");
        assert.equal(h.readout()["status"], "Nominal");
      } finally {
        h.cleanup();
      }
    });
  }

  it("still shows a fault if reduced motion turns on before the ground notices it", async () => {
    const h = await boot({ random: SEEDS.hungComputer });
    try {
      h.advanceFrames(2);
      h.fault.click();
      fly(h, 0.5);
      assert.ok(!isBroken(h));
      h.setReducedMotion(true);
      h.advanceFrames(2);
      assert.ok(isBroken(h));
      assert.match(h.message.textContent, /^Something is wrong\./);
    } finally {
      h.cleanup();
    }
  });

  it("does not trigger a due fault when reduced motion turns on before the next frame", async () => {
    const h = await boot({ random: 0 });
    try {
      h.advanceFrames(1);
      h.fault.click();
      h.setReducedMotion(true);
      // A turn ends in view of the ground, where the due fault could start.
      h.choiceButton("pointing", "planet").click();
      assert.equal(h.readout()["signal"], "Locked");
      assert.ok(!isBroken(h));
    } finally {
      h.cleanup();
    }
  });

  it("never do with reduced motion, but still come on request", async () => {
    const h = await boot({ random: 0, reducedMotion: true });
    // Every order skips ahead, so together these outlast any calm.
    const flyAround = (): void => {
      for (let i = 0; i < 30; i += 1) {
        h.choiceButton("orbit", i % 2 === 0 ? "high" : "low").click();
        assert.ok(!isBroken(h));
      }
    };
    try {
      h.advanceFrames(1);
      flyAround();
      h.fault.click();
      assert.ok(isBroken(h));
      h.fixButton(FAULTS[h.savedState().fault!].fix).click();
      flyAround();
    } finally {
      h.cleanup();
    }
  });

  it("wait while the controls are closed", async () => {
    const h = await boot({ random: 0 });
    try {
      h.choiceButton("pointing", "planet").click();
      h.controls.open = false;
      fly(h, 200);
      assert.ok(!isBroken(h));
      h.controls.open = true;
      fly(h, 49);
      assert.ok(!isBroken(h));
      waitForFault(h);
    } finally {
      h.cleanup();
    }
  });

  it("follow a repair after a new calm, with a different fault", async () => {
    const h = await boot({ random: 0 });
    try {
      h.choiceButton("pointing", "planet").click();
      const first = waitForFault(h);
      h.fixButton(FAULTS[first].fix).click();
      for (let i = 0; i < MAX_WAIT_SECONDS && isBroken(h); i += 1) fly(h, 1);
      assert.ok(!isBroken(h));
      fly(h, 48);
      assert.ok(!isBroken(h));
      assert.notEqual(waitForFault(h), first);
    } finally {
      h.cleanup();
    }
  });
});
