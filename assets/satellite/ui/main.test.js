// Tests for assets/satellite/ui/main.ts: DOM updates, controls, messaging,
// reduced-motion behavior, focus management, and localStorage persistence.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FAULTS, ORBITS } from "../mission/index.ts";
import { POINTINGS } from "../protocol/index.ts";

const TELEMETRY_FIELDS = ["orbit", "altitude", "status", "jets", "error", "wheels", "signal", "nextLabel", "next"];
const FIX_NAMES = Object.keys(FAULTS).map((name) => FAULTS[name].fix);

let nextModuleCase = 0;

// Minimal fake DOM element matching the API surface main.ts reads and writes.
const createElement = (doc, { dataset = {}, value = "", inert = false, hidden = false, open = true } = {}) => {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const el = {
    dataset: { ...dataset },
    value,
    inert,
    hidden,
    open,
    textContent: "",
    parentNode: null,
    focusCount: 0,
    getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
    setAttribute: (name, val) => attrs.set(name, String(val)),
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
      if (child.parentNode && child.parentNode !== el) {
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

const createStorage = ({ initial = {}, throws = false } = {}) => {
  const store = new Map(Object.entries(initial));
  return {
    store,
    getItem: (key) => {
      if (throws) throw new Error("storage blocked");
      return store.has(key) ? store.get(key) : null;
    },
    setItem: (key, value) => {
      if (throws) throw new Error("storage blocked");
      store.set(key, String(value));
    },
  };
};

const createHarness = ({
  reducedMotion = false,
  initialStorage = {},
  storageThrows = false,
  omitSelector = null,
  random = null,
} = {}) => {
  const doc = { activeElement: null };
  const craft = createElement(doc);
  const far = createElement(doc);
  const near = createElement(doc);
  near.append(craft);
  const rings = [createElement(doc), createElement(doc)];
  const panel = createElement(doc);
  const fields = TELEMETRY_FIELDS.map((field) => createElement(doc, { dataset: { field } }));
  const controls = createElement(doc, { hidden: true, open: true });
  const flightPanel = createElement(doc, { inert: false });
  const repairPanel = createElement(doc, { inert: true });
  const choices = [
    ...POINTINGS.map((value) => createElement(doc, { dataset: { command: "pointing" }, value })),
    ...Object.keys(ORBITS).map((value) => createElement(doc, { dataset: { command: "orbit" }, value })),
  ];
  for (const button of choices) flightPanel.append(button);
  const unload = createElement(doc);
  const fault = createElement(doc);
  flightPanel.append(unload);
  flightPanel.append(fault);
  const fixes = FIX_NAMES.map((fix) => createElement(doc, { dataset: { fix } }));
  for (const button of fixes) repairPanel.append(button);
  const message = createElement(doc);

  const single = new Map([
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
  if (omitSelector) single.delete(omitSelector);

  const multi = new Map([
    [".orbit__ring", rings],
    [".telemetry [data-field]", fields],
    [".controls [data-command]", choices],
    [".controls [data-fix]", fixes],
  ]);

  doc.querySelector = (selector) => single.get(selector) ?? null;
  doc.querySelectorAll = (selector) => multi.get(selector) ?? [];

  const mediaListeners = [];
  const media = {
    matches: reducedMotion,
    addEventListener: (type, fn) => {
      if (type === "change") mediaListeners.push(fn);
    },
  };

  const windowListeners = new Map();
  let rafQueue = [];
  let nowMs = 0;

  const storage = createStorage({ initial: initialStorage, throws: storageThrows });

  const advanceFrames = (count, dtMs = 50) => {
    for (let i = 0; i < count; i += 1) {
      const pending = rafQueue;
      rafQueue = [];
      nowMs += dtMs;
      for (const cb of pending) cb(nowMs);
    }
  };

  const triggerPagehide = () => {
    for (const fn of windowListeners.get("pagehide") ?? []) fn();
  };

  const setReducedMotion = (matches) => {
    media.matches = matches;
    for (const fn of mediaListeners) fn();
  };

  // The simulation's state, read the way a reload would: through storage.
  const savedState = () => {
    triggerPagehide();
    return JSON.parse(storage.store.get("satellite"));
  };

  const readout = () => Object.fromEntries(fields.map((f) => [f.dataset.field, f.textContent]));
  const choiceButton = (cmd, value) => choices.find((b) => b.dataset.command === cmd && b.value === value);
  const fixButton = (fix) => fixes.find((b) => b.dataset.fix === fix);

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
      const saved = {
        document: globalThis.document,
        localStorage: globalThis.localStorage,
        matchMedia: globalThis.matchMedia,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        addEventListener: globalThis.addEventListener,
      };
      const savedRandom = Math.random;
      if (random !== null) Math.random = () => random;
      globalThis.document = doc;
      globalThis.localStorage = storage;
      globalThis.matchMedia = () => media;
      globalThis.requestAnimationFrame = (cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      };
      globalThis.addEventListener = (type, fn) => {
        const list = windowListeners.get(type) ?? [];
        list.push(fn);
        windowListeners.set(type, list);
      };
      return () => {
        Math.random = savedRandom;
        for (const [key, val] of Object.entries(saved)) {
          if (val === undefined) delete globalThis[key];
          else globalThis[key] = val;
        }
      };
    },
  };
};

const boot = async (options) => {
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

describe("satellite page controller (main.ts)", () => {
  it("places the spacecraft, reveals controls, and renders initial readout", async () => {
    const h = await boot();
    try {
      assert.equal(h.craft.dataset.placed, "");
      assert.equal(h.controls.hidden, false);
      assert.match(h.craft.getAttribute("transform"), /^translate\([^)]+\) rotate\([^)]+\)$/);
      assert.equal(h.craft.dataset.engine, "off");
      assert.equal(h.craft.dataset.jets, "off");
      for (const ring of h.rings) assert.match(ring.getAttribute("d"), /^M.+Z$/);

      const values = h.readout();
      assert.equal(values.orbit, "1");
      assert.equal(values.status, "Nominal");
      assert.equal(values.signal, "Locked");
      assert.equal(h.panel.dataset.signal, "Locked");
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
        if (h.craft.dataset.engine === "on") {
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
      for (let i = 0; i < 400 && h.readout().signal !== "Lost"; i += 1) {
        h.advanceFrames(1, 50);
      }
      assert.equal(h.readout().signal, "Lost");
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

  it("manages faults, panel inert/focus swap, wrong/right fixes, and recovery copy", async () => {
    const h = await boot({ reducedMotion: true });
    try {
      assert.equal(h.readout().next, "Paused");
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

      // Read active fault through the pagehide save boundary (no Math.random patching).
      h.triggerPagehide();
      const activeFault = JSON.parse(h.storage.store.get("satellite")).trouble.fault;
      assert.equal(h.readout().status, activeFault === "hungComputer" ? "Nominal" : "Safe mode");
      const rightFix = FAULTS[activeFault].fix;
      const wrongFix = FIX_NAMES.find((name) => name !== rightFix);

      h.fixButton(wrongFix).click();
      assert.equal(h.message.textContent, `That was not it. Hint: ${FAULTS[activeFault].hint}.`);

      h.fixButton(rightFix).click();
      assert.match(
        h.message.textContent,
        new RegExp(`^Fixed: ${FAULTS[activeFault].cause}\\. It took \\d+ s\\. Faults fixed so far: 1\\.$`),
      );
      assert.equal(h.flightPanel.inert, false);
      assert.equal(h.repairPanel.inert, true);
      assert.equal(h.readout().status, "Nominal");
    } finally {
      h.cleanup();
    }
  });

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
    let savedText;
    try {
      first.choiceButton("orbit", "high").click();
      first.triggerPagehide();
      savedText = first.storage.store.get("satellite");
      assert.equal(typeof savedText, "string");
    } finally {
      first.cleanup();
    }

    const second = await boot({ reducedMotion: true, initialStorage: { satellite: savedText } });
    try {
      assert.equal(second.choiceButton("orbit", "high").getAttribute("aria-pressed"), "true");
    } finally {
      second.cleanup();
    }

    const blocked = await boot({ storageThrows: true });
    try {
      assert.equal(blocked.readout().status, "Nominal");
      assert.doesNotThrow(() => blocked.triggerPagehide());
    } finally {
      blocked.cleanup();
    }
  });

  it("ignores the time a background tab spent without frames", async () => {
    const h = await boot();
    try {
      h.advanceFrames(1);
      const before = h.savedState().motion.angle;
      h.advanceFrames(1, 60_000);
      const moved = h.savedState().motion.angle - before;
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
      assert.equal(h.readout().next, "Paused");
      const still = h.craft.getAttribute("transform");
      h.advanceFrames(20);
      assert.equal(h.craft.getAttribute("transform"), still);

      h.setReducedMotion(false);
      h.advanceFrames(20);
      assert.notEqual(h.craft.getAttribute("transform"), still);
      assert.notEqual(h.readout().next, "Paused");
    } finally {
      h.cleanup();
    }
  });

  it("fires the jets on the side the simulation says", async () => {
    const h = await boot();
    try {
      const seen = new Set();
      h.choiceButton("pointing", "planet").click();
      for (let i = 0; i < 400; i += 1) {
        h.advanceFrames(1, 10);
        const side = { "-1": "left", 0: "off", 1: "right" }[h.savedState().flight.jets];
        assert.equal(h.craft.dataset.jets, side);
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
      const before = h.rings[0].getAttribute("d");
      h.choiceButton("orbit", "low").click();
      const after = h.rings[0].getAttribute("d");
      assert.notEqual(after, before);
      assert.equal(h.rings[1].getAttribute("d"), after);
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
  for (const [name, spoil] of Object.entries({
    "a telemetry field": (h) => {
      h.fields[0].dataset.field = "speed";
    },
    "a command": (h) => {
      h.choices[0].dataset.command = "launch";
    },
    "a command's value": (h) => {
      h.choices[0].value = "moon";
    },
    "a fix": (h) => {
      h.fixes[0].dataset.fix = "kick";
    },
  })) {
    it(`fails loudly for ${name} it does not know`, async () => {
      await assert.rejects(() => boot({ spoil }), /satellite: the page has an unknown value/);
    });
  }
});

const isBroken = (h) => !h.repairPanel.inert;

describe("when faults start by themselves", () => {
  const FRAME_MS = 50;
  // A fault that is due still waits for quiet flight with a signal.
  const MAX_WAIT_SECONDS = 60;

  const fly = (h, seconds) => h.advanceFrames(Math.round((seconds * 1000) / FRAME_MS), FRAME_MS);
  const waitForFault = (h) => {
    for (let i = 0; i < MAX_WAIT_SECONDS && !isBroken(h); i += 1) fly(h, 1);
    assert.ok(isBroken(h), `no fault within ${MAX_WAIT_SECONDS} s of when it was due`);
    return h.savedState().trouble.fault;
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

  for (const { random, least } of [
    { random: 0, least: 50 },
    { random: 0.99, least: 99 },
  ]) {
    it(`leave at least ${least} s of calm after a command when the draw is ${random}`, async () => {
      const h = await boot({ random });
      try {
        h.choiceButton("pointing", "planet").click();
        fly(h, least - 1);
        assert.ok(!isBroken(h));
        waitForFault(h);
      } finally {
        h.cleanup();
      }
    });
  }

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
    // The same draw every time would pick the same fault, if that were allowed.
    const h = await boot({ random: 0 });
    try {
      h.choiceButton("pointing", "planet").click();
      const first = waitForFault(h);
      assert.equal(first, "stuckJet");
      assert.equal(h.craft.dataset.jets, "stuck");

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
