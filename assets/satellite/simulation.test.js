// Tests for the satellite's flight simulation. They describe what it does today,
// so that a rewrite can be checked against them. Run them with `node --test`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FAULTS, ORBITS, POINTINGS, STEP, canUnload, command, hasSignal, initialState, isBurning,
  isFaulted, isSettled, isWaiting, orbitPath, pointingError, project, requested, restore,
  startFault, step, telemetry,
} from "./simulation.js";

const ORBIT_NAMES = Object.keys(ORBITS);
const FAULT_NAMES = Object.keys(FAULTS);
const FIXES = FAULT_NAMES.map((name) => FAULTS[name].fix);
// Longer than any orbit change, including the wait for a signal.
const MAX_SECONDS = 180;

// Runs for a number of seconds, and shows every state on the way to `visit`.
const run = (state, seconds, visit = () => {}) => {
  let current = state;
  for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
    current = step(current);
    visit(current);
  }
  return current;
};

const runUntil = (state, reached, what) => {
  let current = state;
  for (let i = 0; i < MAX_SECONDS / STEP; i += 1) {
    if (reached(current)) return current;
    current = step(current);
  }
  return assert.fail(`not within ${MAX_SECONDS} s: ${what}`);
};

const settle = (state) => runUntil(state, isSettled, "settled");
const fly = (state, order) => settle(command(state, order));
const loseSignal = (state) => runUntil(state, (s) => !hasSignal(s), "signal lost");
const causeFault = (fault, state = initialState()) => {
  const ready = runUntil(state, (s) => isSettled(s) && hasSignal(s), "ready for a fault");
  const faulted = startFault(ready, fault);
  assert.equal(faulted.fault, fault);
  return faulted;
};
const tryFix = (state, fix) =>
  runUntil(command(state, { fix, fixResult: "none" }), (s) => s.fixResult !== "none", `result of ${fix}`);

const deepFreeze = (value) => {
  if (value !== null && typeof value === "object") Object.values(Object.freeze(value)).forEach(deepFreeze);
  return value;
};

// Holds for every state the simulation can reach.
const assertSane = (state) => {
  for (const [key, value] of Object.entries(state)) {
    if (typeof value === "number") assert.ok(Number.isFinite(value), `${key} is ${value}`);
  }
  assert.ok(state.wheelLoad >= 0 && state.wheelLoad <= 1, `wheel load is ${state.wheelLoad}`);
  assert.ok(state.radius > ORBITS.low - 5 && state.radius < ORBITS.high + 5, `radius is ${state.radius}`);
  assert.ok(Math.abs(state.attitude) <= 180, `attitude is ${state.attitude}`);
};

describe("quiet flight", () => {
  it("starts settled, in view and in the middle orbit", () => {
    const state = initialState();
    assert.ok(isSettled(state));
    assert.ok(hasSignal(state));
    assert.equal(state.radius, ORBITS.middle);
  });

  it("goes around the middle orbit in 24 seconds", () => {
    const start = initialState();
    assert.ok(Math.abs(run(start, 24).angle - start.angle - 360) < 0.01);
  });

  it("loses the signal behind the planet and gets it back", () => {
    const lost = loseSignal(initialState());
    assert.equal(telemetry(lost).signal, "Lost");
    assert.equal(project(lost.radius, lost.angle).near, false);
    assert.equal(telemetry(runUntil(lost, hasSignal, "signal back")).signal, "Locked");
  });

  it("unloads the wheels by itself before they are full", () => {
    let highest = 0;
    const unloading = runUntil(initialState(), (state) => {
      highest = Math.max(highest, state.wheelLoad);
      return state.unloading;
    }, "unloading");
    assert.ok(highest > 0.79 && highest < 0.81, `unloaded at ${highest}`);
    assert.ok(settle(unloading).wheelLoad < 0.11);
  });
});

describe("commands", () => {
  for (const from of ORBIT_NAMES) {
    for (const to of ORBIT_NAMES.filter((name) => name !== from)) {
      it(`changes from the ${from} to the ${to} orbit in two burns`, () => {
        const start = fly(initialState(), { orbit: from });
        let burns = 0;
        let burning = false;
        const end = runUntil(command(start, { orbit: to }), (state) => {
          if (isBurning(state) && state.phase !== burning) burns += 1;
          burning = isBurning(state) && state.phase;
          return isSettled(state);
        }, "settled");
        assert.equal(burns, 2);
        assert.ok(Math.abs(end.radius - ORBITS[to]) < 0.1);
      });
    }
  }

  for (const pointing of POINTINGS) {
    it(`turns to ${pointing} and stays there for a whole orbit`, () => {
      const other = POINTINGS.find((name) => name !== pointing);
      const start = fly(fly(initialState(), { pointing: other }), { pointing });
      run(start, 24, (state) => assert.ok(pointingError(state) < 2, `error is ${pointingError(state)}`));
    });
  }

  it("unloads the wheels on request", () => {
    const start = initialState();
    assert.ok(canUnload(start));
    const end = fly(start, { unload: true });
    assert.ok(end.wheelLoad < start.wheelLoad);
    assert.ok(!canUnload(end));
  });

  it("unloads fairly full wheels before an orbit change", () => {
    const loaded = runUntil(initialState(), (state) => state.wheelLoad > 0.6 && hasSignal(state), "loaded wheels");
    const burning = runUntil(command(loaded, { orbit: "high" }), isBurning, "burning");
    assert.ok(burning.wheelLoad < 0.2, `wheel load is ${burning.wheelLoad}`);
  });

  it("holds commands sent without a signal until it is back", () => {
    const hidden = loseSignal(initialState());
    const sent = command(command(hidden, { pointing: "planet" }), { orbit: "high" });
    assert.ok(isWaiting(sent));
    assert.equal(sent.pointing, "sun");
    assert.equal(requested(sent).pointing, "planet");
    assert.equal(requested(sent).orbit, "high");

    const back = runUntil(sent, hasSignal, "signal back");
    assert.ok(isWaiting(back));
    const delivered = step(back);
    assert.ok(!isWaiting(delivered));
    assert.equal(delivered.pointing, "planet");
    assert.equal(delivered.orbit, "high");
  });
});

describe("faults", () => {
  it("each have their own fix", () => {
    const fixes = Object.fromEntries(FAULT_NAMES.map((name) => [name, FAULTS[name].fix]));
    assert.deepEqual(fixes, {
      stuckJet: "closeValves",
      stoppedWheel: "restartWheels",
      hungComputer: "reboot",
      deadRadio: "switchRadio",
    });
  });

  for (const fault of FAULT_NAMES) {
    for (const fix of FIXES) {
      const works = FAULTS[fault].fix === fix;
      it(`${fault} is ${works ? "" : "not "}cured by ${fix}`, () => {
        const after = tryFix(run(causeFault(fault), 1), fix);
        assert.equal(after.fixResult, works ? "worked" : "failed");
        assert.equal(after.fault, works ? "none" : fault);
        assert.equal(after.recoveries, works ? 1 : 0);
        assert.equal(after.fix, "none");
      });
    }

    it(`flies on normally after ${fault}`, () => {
      const cured = tryFix(run(causeFault(fault), 20), FAULTS[fault].fix);
      assert.equal(telemetry(settle(cured)).status, "Nominal");
    });

    it(`lasts through any number of wrong fixes for ${fault}`, () => {
      const wrong = FIXES.filter((fix) => fix !== FAULTS[fault].fix);
      assert.equal(wrong.reduce(tryFix, causeFault(fault)).fault, fault);
    });
  }

  it("stuckJet fills the wheels, then spins the satellite", () => {
    const start = causeFault("stuckJet");
    const early = run(start, 2);
    assert.ok(early.wheelLoad > start.wheelLoad + 0.2);
    assert.ok(pointingError(early) < 2);
    assert.equal(telemetry(early).jets, "Firing");
    const full = run(start, 10);
    assert.equal(full.wheelLoad, 1);
    assert.ok(pointingError(full) > 12);
  });

  it("stoppedWheel drifts off target while the wheel load stands still", () => {
    const start = causeFault("stoppedWheel");
    const later = run(start, 8);
    assert.equal(later.wheelLoad, start.wheelLoad);
    assert.ok(pointingError(later) > 12);
  });

  it("hungComputer repeats its last readout while the satellite flies on", () => {
    const start = causeFault("hungComputer");
    const later = run(start, 8);
    assert.deepEqual(telemetry(later), telemetry(start));
    assert.ok(later.angle > start.angle + 90);
  });

  it("deadRadio loses the signal in plain view", () => {
    const start = causeFault("deadRadio");
    assert.ok(hasSignal(start));
    assert.equal(telemetry(start).signal, "Lost");
    assert.equal(telemetry(start).next, "Unknown");
  });

  it("start only from quiet flight in view", () => {
    const quiet = initialState();
    const states = {
      hidden: loseSignal(quiet),
      turning: run(command(quiet, { pointing: "planet" }), 0.2),
      burning: runUntil(command(quiet, { orbit: "low" }), isBurning, "burning"),
      faulted: causeFault("deadRadio"),
    };
    for (const [name, state] of Object.entries(states)) {
      assert.equal(startFault(state, "stuckJet"), state, name);
    }
  });
});

describe("saved flights", () => {
  // JSON turns -0 into 0, which behaves the same here.
  const save = (state) => JSON.stringify(state);

  it("resume in the middle of an orbit change", () => {
    const burning = runUntil(command(initialState(), { orbit: "high" }), isBurning, "burning");
    const resumed = restore(save(burning));
    assert.equal(save(resumed), save({ ...initialState(), ...burning }));
    assert.equal(save(run(resumed, 60)), save(run({ ...initialState(), ...burning }, 60)));
  });

  it("keep commands that wait for a signal", () => {
    const waiting = command(loseSignal(initialState()), { orbit: "low" });
    assert.deepEqual(restore(save(waiting)).pending, { orbit: "low" });
  });

  it("come back without the fault or its fix", () => {
    const hidden = loseSignal(causeFault("stuckJet"));
    const restored = restore(save(command(hidden, { fix: "reboot", fixResult: "none" })));
    assert.ok(!isFaulted(restored));
    assert.ok(!isWaiting(restored));
    assert.equal(restored.heldReadout, null);
    assert.equal(telemetry(settle(restored)).status, "Nominal");
  });

  const good = initialState();
  const bad = {
    "nothing saved": null,
    "text that is not JSON": "{",
    "JSON that is not an object": "7",
    "JSON null": "null",
    "an empty object": "{}",
    "a missing number": save({ ...good, angle: undefined }),
    "a number as text": save({ ...good, angle: "45" }),
    "a radius inside the planet": save({ ...good, radius: 10 }),
    "a wheel load above 1": save({ ...good, wheelLoad: 1.5 }),
    "an unknown phase": save({ ...good, phase: "landing" }),
    "a burn without a direction": save({ ...good, phase: "firstBurn" }),
    "an unknown orbit": save({ ...good, orbit: "toString" }),
    "an unknown pointing": save({ ...good, pointing: "moon" }),
    "an unknown waiting orbit": save({ ...good, pending: { orbit: "escape" } }),
  };
  for (const [name, text] of Object.entries(bad)) {
    it(`start over from ${name}`, () => assert.deepEqual(restore(text), good));
  }
});

describe("drawing", () => {
  it("puts the satellite on the ring drawn for its orbit", () => {
    // The ring has a point every 4 degrees, so compare at one of them.
    const state = { ...initialState(), angle: 40 };
    const { x, y } = project(state.radius, state.angle);
    const point = orbitPath(state)[10];
    assert.ok(Math.hypot(point.x - x, point.y - y) < 1e-9);
  });

  it("puts the near half in front of the planet", () => {
    assert.equal(project(ORBITS.middle, 90).near, true);
    assert.equal(project(ORBITS.middle, 270).near, false);
  });
});

// Mulberry32. A fixed seed makes every run of these tests fly the same flights.
const generator = (seed) => {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
};

// One visitor action, limited to what main.js allows in this state.
const act = (state, random) => {
  const pick = (choices) => choices[Math.floor(random() * choices.length)];
  if (isFaulted(state)) {
    return requested(state).fix === "none" ? command(state, { fix: pick(FIXES), fixResult: "none" }) : state;
  }
  const actions = [
    () => command(state, { orbit: pick(ORBIT_NAMES) }),
    () => command(state, { pointing: pick(POINTINGS) }),
    () => (canUnload(state) ? command(state, { unload: true }) : state),
    () => startFault(state, pick(FAULT_NAMES)),
  ];
  return pick(actions)();
};

const randomFlight = (seed, visit) => {
  const random = generator(seed);
  let state = initialState();
  for (let i = 0; i < 25; i += 1) state = run(act(state, random), random() * 15, visit);
  return state;
};

describe("random flights", () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    it(`flight ${seed} stays sane and settles`, () => {
      const end = randomFlight(seed, assertSane);
      // A fix may still be waiting for a signal.
      const idle = settle(end);
      const healthy = isFaulted(idle) ? tryFix(idle, FAULTS[idle.fault].fix) : idle;
      assert.equal(telemetry(settle(healthy)).status, "Nominal");
    });
  }

  it("are the same every time", () => {
    assert.deepEqual(randomFlight(7), randomFlight(7));
  });

  it("never change a state they were given", () => {
    // Modules run in strict mode, so writing to a frozen object throws.
    const random = generator(3);
    let state = deepFreeze(initialState());
    for (let i = 0; i < 6000; i += 1) {
      state = deepFreeze(step(i % 600 === 0 ? deepFreeze(act(state, random)) : state));
    }
  });
});

// Every 15 seconds of one flight, recorded from the simulation. A change here means
// the satellite flies differently: record it again only if that was the point.
const RECORDED = [
  ["coast", 160.128143824, 247.132659535, 109.772987989, 0.515666667],
  ["circular", 160.000004765, 422.995300007, -33.016407926, 0.729666667],
  ["circular", 160, 599.31908697, 107.10256459, 0.148416667],
  ["coast", 103.893193813, 820.420539202, 120.174138998, 0.421416667],
  ["circular", 104.001685599, 1154.162750806, -67.767509718, 0.706083333],
  ["circular", 104.000000074, 1490.627694545, -76.561824408, 0.124833333],
  ["circular", 104, 1827.09345166, -92.863288043, 0.304833333],
  ["circular", 104, 2163.559208811, -141.049526831, 0.484833333],
];

const recordedFlight = () => {
  const orders = [
    { orbit: "high", pointing: "planet" }, {}, { pointing: "travel" }, { orbit: "low" }, {}, {}, { unload: true }, {},
  ];
  let state = initialState();
  return orders.map((order) => {
    state = run(command(state, order), 15);
    return [state.phase, state.radius, state.angle, state.attitude, state.wheelLoad];
  });
};

describe("the recorded flight", () => {
  it("is flown the same way again", () => {
    const flown = recordedFlight();
    assert.equal(flown.length, RECORDED.length);
    flown.forEach(([phase, ...numbers], i) => {
      const [wantedPhase, ...wanted] = RECORDED[i];
      const where = `after ${(i + 1) * 15} s`;
      assert.equal(phase, wantedPhase, where);
      // Math.sin and the like may differ in the last bits between engines.
      numbers.forEach((n, j) => assert.ok(Math.abs(n - wanted[j]) < 1e-6, `${where}: ${n}, not ${wanted[j]}`));
    });
  });
});
