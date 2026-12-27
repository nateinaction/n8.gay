// Tests for a whole flight, through the mission's public interface. The shared
// fixtures in mission.fixtures.json are plain data, so that a rewrite in another
// language can be checked against them too. Run them with `node --test`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { orbitPath as pathOf, project as projectFrom } from "../physics/index.ts";
import { POINTINGS } from "../protocol/index.ts";
import { sense } from "../satellite/index.ts";
import { formatReadout } from "../ui/format.ts";
import {
  FAULTS,
  ORBITS,
  STEP,
  canUnload,
  command,
  consoleView,
  hasSignal,
  initialState,
  isFaulted,
  isSettled,
  isWaiting,
  requested,
  restore,
  save,
  sceneView,
  startFault,
  step,
} from "./index.ts";
import { WORLD } from "./state.ts";

const FIXTURES = JSON.parse(readFileSync(new URL("./mission.fixtures.json", import.meta.url), "utf8"));
const ORBIT_NAMES = Object.keys(ORBITS);
const FAULT_NAMES = Object.keys(FAULTS);
const FIXES = FAULT_NAMES.map((name) => FAULTS[name].fix);
// Longer than any orbit change, including the wait for a signal.
const MAX_SECONDS = 180;
const RECORDED_FIELDS = ["radius", "angle", "attitude", "wheelLoad"];

const wrap = (angle) => angle - 360 * Math.round(angle / 360);
const telemetry = (state) => formatReadout(consoleView(state));
const reportedAngle = (state) => consoleView(state).telemetry.angle;
// The true error, even while a hung computer repeats an old one.
const pointingError = (state) => sense(WORLD, state, state.trouble.fault).pointingError;
const isBurning = (state) => sceneView(state).engineOn;
const phaseOf = (state) => state.flight.maneuver.phase;
const project = (radius, angle) => projectFrom(WORLD.observer, radius, angle);
const orbitPath = (state) => pathOf(WORLD, state.motion);

// Runs for a number of seconds, and shows every state on the way to `visit`.
const run = (state, seconds, visit = () => {}) => {
  let current = state;
  for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
    current = step(current);
    visit(current);
  }
  return current;
};

const foldUntil = (state, initial, update, reached, what) => {
  let current = state;
  let acc = initial;
  for (let i = 0; i < MAX_SECONDS / STEP; i += 1) {
    acc = update(acc, current);
    if (reached(current)) return { state: current, result: acc };
    current = step(current);
  }
  return assert.fail(`not within ${MAX_SECONDS} s: ${what}`);
};

const runUntil = (state, reached, what) => foldUntil(state, null, () => null, reached, what).state;

const settle = (state) => runUntil(state, isSettled, "settled");
const fly = (state, order) => settle(command(state, order));
const loseSignal = (state) => runUntil(state, (s) => !hasSignal(s), "signal lost");
const causeFault = (fault, state = initialState()) => {
  const ready = runUntil(state, (s) => isSettled(s) && hasSignal(s), "ready for a fault");
  const faulted = startFault(ready, fault);
  assert.equal(faulted.trouble.fault, fault);
  return faulted;
};

const tryFix = (state, fix) => {
  const sent = command(state, { fix: fix });
  // When sent without a signal after a prior failed fix, top-level fixResult
  // stays "failed" until signal returns and the pending fix is delivered.
  const delivered = isWaiting(sent) ? step(runUntil(sent, hasSignal, `signal for ${fix}`)) : sent;
  return runUntil(delivered, (s) => s.trouble.fixResult !== "none", `result of ${fix}`);
};

// Bounded by maxDepth: simulation states are shallow, acyclic plain records.
const deepFreeze = (value, maxDepth = 10) => {
  assert.ok(maxDepth >= 0, "state nesting exceeded depth bound");
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child, maxDepth - 1);
  }
  return value;
};

// Distance from point p to line segment a-b, to test orbit rings independent of point count.
const pointToSegment = (p, a, b) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

const distanceToRing = (point, ring) => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    best = Math.min(best, pointToSegment(point, ring[i], ring[(i + 1) % ring.length]));
  }
  return best;
};

const observableSummary = (state) => ({
  telemetry: telemetry(state),
  position: project(state.motion.radius, state.motion.angle),
  pointingError: pointingError(state),
  burning: isBurning(state),
  settled: isSettled(state),
  waiting: isWaiting(state),
  requested: requested(state),
});

// Holds for every state the simulation can reach, checked via observable outputs
// plus core physical bounds rather than walking raw object keys.
const assertTelemetrySane = (state) => {
  const readout = telemetry(state);
  for (const [field, text] of Object.entries(readout)) {
    assert.equal(typeof text, "string", `${field} is not a string`);
    assert.ok(!text.includes("NaN") && !text.includes("Infinity"), `${field} is ${text}`);
  }
};

const assertSane = (state) => {
  const { x, y } = project(state.motion.radius, state.motion.angle);
  assert.ok(Number.isFinite(x) && Number.isFinite(y), `projection is (${x}, ${y})`);
  assert.ok(Number.isFinite(pointingError(state)), `pointing error is ${pointingError(state)}`);
  assert.ok(Number.isFinite(state.motion.angle), `angle is ${state.motion.angle}`);
  assert.ok(
    Number.isFinite(state.motion.wheelLoad) && state.motion.wheelLoad >= 0 && state.motion.wheelLoad <= 1,
    `wheel load is ${state.motion.wheelLoad}`,
  );
  assert.ok(
    Number.isFinite(state.motion.radius) &&
      state.motion.radius > ORBITS.low - 5 &&
      state.motion.radius < ORBITS.high + 5,
    `radius is ${state.motion.radius}`,
  );
  assert.ok(
    Number.isFinite(state.motion.attitude) && Math.abs(state.motion.attitude) <= 180,
    `attitude is ${state.motion.attitude}`,
  );
};

describe("quiet flight", () => {
  it("starts settled, in view and in the middle orbit", () => {
    const state = initialState();
    assert.ok(isSettled(state));
    assert.ok(hasSignal(state));
    assert.equal(state.motion.radius, ORBITS.middle);
  });

  it("goes around the middle orbit in 24 seconds", () => {
    const start = initialState();
    assert.ok(Math.abs(run(start, 24).motion.angle - start.motion.angle - 360) < 0.01);
  });

  it("loses the signal behind the planet and gets it back", () => {
    const lost = loseSignal(initialState());
    assert.equal(telemetry(lost).signal, "Lost");
    assert.equal(project(lost.motion.radius, lost.motion.angle).near, false);
    assert.equal(telemetry(runUntil(lost, hasSignal, "signal back")).signal, "Locked");
  });

  it("unloads the wheels by itself before they are full", () => {
    const { state: unloading, result: highest } = foldUntil(
      initialState(),
      0,
      (maxLoad, s) => Math.max(maxLoad, s.motion.wheelLoad),
      (s) => s.flight.unloading,
      "unloading",
    );
    assert.ok(highest > 0.79 && highest < 0.81, `unloaded at ${highest}`);
    assert.ok(settle(unloading).motion.wheelLoad < 0.11);
  });
});

describe("telemetry", () => {
  it("formats orbit count, altitude, error, wheels, jets, and signal countdown", () => {
    const start = initialState();
    const initial = telemetry(start);
    assert.equal(initial.orbit, "1");
    assert.equal(initial.altitude, "1.06 radii");
    assert.equal(initial.status, "Nominal");
    assert.equal(initial.jets, "Off");
    assert.equal(initial.error, "0°");
    assert.equal(initial.wheels, "30%");
    assert.equal(initial.signal, "Locked");
    assert.equal(initial.nextLabel, "Signal loss in");
    assert.match(initial.next, /^\d+ s$/);

    const nextOrbit = run(start, 25);
    assert.equal(telemetry(nextOrbit).orbit, "2");

    const lost = loseSignal(start);
    const hidden = telemetry(lost);
    assert.equal(hidden.signal, "Lost");
    assert.equal(hidden.nextLabel, "Signal back in");
    assert.match(hidden.next, /^\d+ s$/);
  });

  it("counts down to the moment the signal changes", () => {
    const start = initialState();
    const until = (state, visible) => {
      const { result } = foldUntil(
        state,
        0,
        (n) => n + 1,
        (s) => hasSignal(s) === visible,
        "signal change",
      );
      return (result - 1) * STEP;
    };
    const lost = loseSignal(start);
    for (const [state, visible] of [
      [start, false],
      [lost, true],
    ]) {
      const shown = Number.parseInt(telemetry(state).next, 10);
      const real = until(state, visible);
      // It looks ahead a degree at a time and rounds up to a second.
      assert.ok(shown >= real && shown < real + 1.1, `shows ${shown} s, but it takes ${real} s`);
    }
  });

  it("reports all six flight statuses", () => {
    const start = initialState();
    assert.equal(telemetry(start).status, "Nominal");

    const slewing = run(command(start, { pointing: "planet" }), 0.2);
    assert.equal(telemetry(slewing).status, "Slewing");

    const unloading = runUntil(command(start, { unload: true }), (s) => s.flight.unloading, "unloading");
    assert.equal(telemetry(unloading).status, "Unloading");

    const burning = runUntil(command(start, { orbit: "high" }), isBurning, "burning");
    assert.equal(telemetry(burning).status, "Main burn");

    const coasting = runUntil(burning, (s) => phaseOf(s) === "coast", "coasting");
    assert.equal(telemetry(coasting).status, "Coasting");

    const faulted = causeFault("deadRadio");
    assert.equal(telemetry(faulted).status, "Safe mode");
  });
});

describe("commands", () => {
  for (const from of ORBIT_NAMES) {
    for (const to of ORBIT_NAMES.filter((name) => name !== from)) {
      it(`changes from the ${from} to the ${to} orbit in two burns`, () => {
        const start = fly(initialState(), { orbit: from });
        const { state: end, result } = foldUntil(
          command(start, { orbit: to }),
          { burns: 0, lastBurnPhase: null },
          ({ burns, lastBurnPhase }, state) => {
            const currentPhase = isBurning(state) ? phaseOf(state) : null;
            return {
              burns: burns + (currentPhase !== null && currentPhase !== lastBurnPhase ? 1 : 0),
              lastBurnPhase: currentPhase,
            };
          },
          isSettled,
          "settled",
        );
        assert.equal(result.burns, 2);
        assert.ok(Math.abs(end.motion.radius - ORBITS[to]) < 0.1);
      });
    }
  }

  // Independent direction checks so a wrong goalAttitude calculation cannot pass.
  const expectedAttitude = {
    sun: () => 0,
    planet: (state) => {
      const { x, y } = project(state.motion.radius, state.motion.angle);
      return wrap((Math.atan2(-y, -x) * 180) / Math.PI + 135);
    },
    travel: (state) => {
      const before = project(state.motion.radius, state.motion.angle);
      const after = project(state.motion.radius, step(state).motion.angle);
      return wrap((Math.atan2(after.y - before.y, after.x - before.x) * 180) / Math.PI + 135);
    },
  };

  for (const pointing of POINTINGS) {
    it(`turns to ${pointing} and stays aligned with the real target for a whole orbit`, () => {
      const other = POINTINGS.find((name) => name !== pointing);
      const start = fly(fly(initialState(), { pointing: other }), { pointing });
      run(start, 24, (state) => {
        assert.ok(pointingError(state) < 2, `pointingError is ${pointingError(state)}`);
        const actualDiff = Math.abs(wrap(expectedAttitude[pointing](state) - state.motion.attitude));
        assert.ok(actualDiff < 2, `attitude ${state.motion.attitude} differs from ${pointing} target by ${actualDiff}`);
      });
    });
  }

  it("unloads the wheels on request", () => {
    const start = initialState();
    assert.ok(canUnload(start));
    const end = fly(start, { unload: true });
    assert.ok(end.motion.wheelLoad < start.motion.wheelLoad);
    assert.ok(!canUnload(end));

    const fired = [];
    run(command(start, { unload: true }), 1, (state) => fired.push(sceneView(state).jets));
    assert.deepEqual(
      [...new Set(fired)].toSorted((a, b) => a - b),
      [-1, 0],
    );
  });

  it("unloads fairly full wheels before an orbit change", () => {
    const loaded = runUntil(
      initialState(),
      (state) => state.motion.wheelLoad > 0.6 && hasSignal(state),
      "loaded wheels",
    );
    const burning = runUntil(command(loaded, { orbit: "high" }), isBurning, "burning");
    assert.ok(burning.motion.wheelLoad < 0.2, `wheel load is ${burning.motion.wheelLoad}`);
    // They start at once, well before the load at which they would unload anyway.
    const early = run(command(loaded, { orbit: "high" }), 1);
    assert.equal(telemetry(early).status, "Unloading");
  });

  it("holds commands sent without a signal until it is back", () => {
    const hidden = loseSignal(initialState());
    const sent = command(command(hidden, { pointing: "planet" }), { orbit: "high" });
    assert.ok(isWaiting(sent));
    assert.equal(sent.flight.pointing, "sun");
    assert.equal(requested(sent).pointing, "planet");
    assert.equal(requested(sent).orbit, "high");

    const back = runUntil(sent, hasSignal, "signal back");
    assert.ok(isWaiting(back));
    const delivered = step(back);
    assert.ok(!isWaiting(delivered));
    assert.equal(delivered.flight.pointing, "planet");
    assert.equal(delivered.flight.orbit, "high");
  });

  it("delivers a queued wheel unload once signal returns", () => {
    const hidden = loseSignal(initialState());
    const sent = command(hidden, { unload: true });
    assert.ok(isWaiting(sent));
    const end = settle(sent);
    assert.ok(!isWaiting(end));
    assert.ok(!canUnload(end));
  });
});

describe("faults", () => {
  it("matches the shared fault table metadata", () => {
    assert.deepEqual(FAULTS, FIXTURES.faults);
  });

  for (const fault of FAULT_NAMES) {
    for (const fix of FIXES) {
      const works = FAULTS[fault].fix === fix;
      it(`${fault} is ${works ? "" : "not "}cured by ${fix}`, () => {
        const after = tryFix(run(causeFault(fault), 1), fix);
        assert.equal(after.trouble.fixResult, works ? "worked" : "failed");
        assert.equal(after.trouble.fault, works ? null : fault);
        assert.equal(after.trouble.recoveries, works ? 1 : 0);
        assert.equal(after.trouble.fix, null);
      });
    }

    it(`flies on normally after ${fault}`, () => {
      const cured = tryFix(run(causeFault(fault), 20), FAULTS[fault].fix);
      assert.equal(telemetry(settle(cured)).status, "Nominal");
    });

    it(`lasts through any number of wrong fixes for ${fault}`, () => {
      const wrong = FIXES.filter((fix) => fix !== FAULTS[fault].fix);
      assert.equal(wrong.reduce(tryFix, causeFault(fault)).trouble.fault, fault);
    });
  }

  it("takes about two seconds to complete a fix", () => {
    const started = command(causeFault("deadRadio"), { fix: "switchRadio" });
    const mid = run(started, 1.5);
    assert.equal(mid.trouble.fixResult, "none");
    assert.ok(isFaulted(mid));
    const done = run(mid, 1);
    assert.equal(done.trouble.fixResult, "worked");
    assert.ok(!isFaulted(done));
  });

  it("delivers a queued fix when signal returns even after a prior failed fix", () => {
    const failed = tryFix(causeFault("stuckJet"), "reboot");
    assert.equal(failed.trouble.fixResult, "failed");
    const hidden = loseSignal(failed);
    const cured = tryFix(hidden, "closeValves");
    assert.equal(cured.trouble.fixResult, "worked");
    assert.ok(!isFaulted(cured));
    assert.equal(cured.trouble.recoveries, 1);
  });

  it("turns back to the sun in safe mode when faulted from another pointing", () => {
    const facingPlanet = runUntil(
      fly(initialState(), { pointing: "planet" }),
      (s) => isSettled(s) && hasSignal(s) && Math.abs(s.motion.attitude) > 45,
      "facing away from sun",
    );
    const faulted = causeFault("deadRadio", facingPlanet);
    const safeSun = run(faulted, 6);
    assert.ok(Math.abs(safeSun.motion.attitude) < 2, `safe mode attitude is ${safeSun.motion.attitude}`);
  });

  it("stuckJet fills the wheels, then spins the satellite", () => {
    const start = causeFault("stuckJet");
    const early = run(start, 2);
    assert.ok(early.motion.wheelLoad > start.motion.wheelLoad + 0.2);
    assert.ok(pointingError(early) < 2);
    assert.equal(telemetry(early).jets, "Firing");
    const full = run(start, 10);
    assert.equal(full.motion.wheelLoad, 1);
    assert.ok(pointingError(full) > 12);
  });

  it("stoppedWheel drifts off target with jets off and wheel load frozen", () => {
    const start = causeFault("stoppedWheel");
    const later = run(start, 8);
    assert.equal(later.motion.wheelLoad, start.motion.wheelLoad);
    assert.equal(telemetry(later).jets, "Off");
    assert.ok(pointingError(later) > 12);
    assert.ok(later.motion.attitudeRate > 0);
  });

  it("stoppedWheel spins in the negative direction when attitude starts negative", () => {
    const negative = runUntil(
      fly(initialState(), { pointing: "planet" }),
      (s) => isSettled(s) && hasSignal(s) && s.motion.attitude < -20,
      "negative attitude",
    );
    const later = run(causeFault("stoppedWheel", negative), 4);
    assert.ok(later.motion.attitudeRate < 0, `attitudeRate is ${later.motion.attitudeRate}`);
  });

  it("hungComputer repeats its last readout while the satellite flies on", () => {
    const start = causeFault("hungComputer");
    const later = run(start, 8);
    assert.deepEqual(telemetry(later), telemetry(start));
    assert.ok(later.motion.angle > start.motion.angle + 90);
    assert.equal(telemetry(loseSignal(start)).signal, "Locked");

    const cured = tryFix(later, "reboot");
    assert.equal(reportedAngle(cured), cured.motion.angle);
    assert.ok(reportedAngle(run(cured, 1)) > reportedAngle(cured));
  });

  it("deadRadio loses the signal in plain view", () => {
    const start = causeFault("deadRadio");
    assert.ok(hasSignal(start));
    assert.equal(telemetry(start).signal, "Lost");
    assert.equal(telemetry(start).next, "Unknown");
  });

  it("start only from quiet flight in view", () => {
    const quiet = initialState();
    const burning = runUntil(command(quiet, { orbit: "low" }), isBurning, "burning");
    const states = {
      hidden: loseSignal(quiet),
      turning: run(command(quiet, { pointing: "planet" }), 0.2),
      aligning: runUntil(command(quiet, { orbit: "high" }), (s) => phaseOf(s) === "align", "aligning"),
      burning,
      coasting: runUntil(burning, (s) => phaseOf(s) === "coast", "coasting"),
      unloadRequested: command(quiet, { unload: true }),
      unloading: runUntil(command(quiet, { unload: true }), (s) => s.flight.unloading, "unloading"),
      waiting: command(loseSignal(quiet), { orbit: "high" }),
      faulted: causeFault("deadRadio"),
    };
    for (const [name, state] of Object.entries(states)) {
      assert.equal(startFault(state, "stuckJet"), state, name);
    }
  });
});

describe("saved flights", () => {
  it("resume in the middle of an orbit change with matching behavior", () => {
    const burning = runUntil(command(initialState(), { orbit: "high" }), isBurning, "burning");
    const resumed = restore(save(burning));
    assert.deepEqual(observableSummary(resumed), observableSummary(burning));

    const resumedLater = run(resumed, 60);
    const originalLater = run(burning, 60);
    assert.deepEqual(telemetry(resumedLater), telemetry(originalLater));
    const resumedPos = project(resumedLater.motion.radius, resumedLater.motion.angle);
    const originalPos = project(originalLater.motion.radius, originalLater.motion.angle);
    assert.ok(Math.hypot(resumedPos.x - originalPos.x, resumedPos.y - originalPos.y) < 1e-9);
  });

  it("preserve recovery count across save and restore", () => {
    const recovered = settle(tryFix(causeFault("deadRadio"), "switchRadio"));
    assert.equal(recovered.trouble.recoveries, 1);
    assert.equal(restore(save(recovered)).trouble.recoveries, 1);
  });

  it("keep commands that wait for a signal", () => {
    const waiting = command(loseSignal(initialState()), { orbit: "low" });
    assert.equal(requested(restore(save(waiting))).orbit, "low");
    assert.ok(isWaiting(restore(save(waiting))));
  });

  it("come back without the fault or its fix", () => {
    const hidden = loseSignal(causeFault("stuckJet"));
    const restored = restore(save(command(hidden, { fix: "reboot" })));
    assert.ok(!isFaulted(restored));
    assert.ok(!isWaiting(restored));
    assert.equal(telemetry(settle(restored)).status, "Nominal");
  });

  const good = initialState();
  for (const [name, text] of Object.entries(FIXTURES.invalidRawSaves)) {
    it(`start over from ${name}`, () => assert.deepEqual(observableSummary(restore(text)), observableSummary(good)));
  }

  // Without this, every case below would pass even if all saves were refused.
  it("come back unchanged from a save with nothing wrong", () => {
    const flown = run(command(initialState(), { orbit: "high" }), 7);
    assert.deepEqual(restore(save(flown)), flown);
  });

  for (const { name, path, value } of FIXTURES.invalidStateCases) {
    it(`start over from ${name}`, () => {
      // Differs from a new flight, so that starting over shows.
      const candidate = JSON.parse(save(run(good, 5)));
      const parent = path.slice(0, -1).reduce((node, key) => node[key], candidate);
      if (value === undefined) delete parent[path.at(-1)];
      else parent[path.at(-1)] = value;
      assert.deepEqual(restore(JSON.stringify(candidate)), good);
    });
  }
});

describe("drawing", () => {
  it("projects the tilted, rolled orbit plane accurately", () => {
    const roll = (-18 * Math.PI) / 180;
    const tilt = 40 / 136;

    const zero = project(ORBITS.middle, 0);
    assert.equal(zero.near, true);
    assert.ok(Math.abs(zero.x - ORBITS.middle * Math.cos(roll)) < 1e-9);
    assert.ok(Math.abs(zero.y - ORBITS.middle * Math.sin(roll)) < 1e-9);

    const front = project(ORBITS.middle, 90);
    assert.equal(front.near, true);
    assert.ok(Math.abs(front.x - -ORBITS.middle * tilt * Math.sin(roll)) < 1e-9);
    assert.ok(Math.abs(front.y - ORBITS.middle * tilt * Math.cos(roll)) < 1e-9);

    const back = project(ORBITS.middle, 270);
    assert.equal(back.near, false);
    assert.ok(Math.abs(back.x + front.x) < 1e-9);
    assert.ok(Math.abs(back.y + front.y) < 1e-9);
  });

  it("puts the satellite on the ring drawn for a circular orbit", () => {
    const state = run(initialState(), 3);
    const point = project(state.motion.radius, state.motion.angle);
    assert.ok(distanceToRing(point, orbitPath(state)) < 0.15);
  });

  it("draws an elliptical transfer ring that passes through the satellite and spans both orbits", () => {
    const coasting = runUntil(command(initialState(), { orbit: "high" }), (s) => phaseOf(s) === "coast", "coasting");
    const ring = orbitPath(coasting);
    const point = project(coasting.motion.radius, coasting.motion.angle);
    assert.ok(distanceToRing(point, ring) < 0.25);

    // An ellipse between middle (136) and high (160) has a noticeably wider semi-major span than middle alone.
    const maxDist = Math.max(...ring.map((p) => Math.hypot(p.x, p.y)));
    assert.ok(maxDist > ORBITS.middle + 10, `transfer ring max radius is ${maxDist}`);
  });
});

// Mulberry32. Intentional mutable closure (code-style Design: closure mutable
// binding) so test helpers can draw sequential random numbers without threading
// PRNG state through every action builder.
const createRng = (seed) => {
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
    return requested(state).fix === null ? command(state, { fix: pick(FIXES) }) : state;
  }
  const actions = [
    () => command(state, { orbit: pick(ORBIT_NAMES) }),
    () => command(state, { pointing: pick(POINTINGS) }),
    () => (canUnload(state) ? command(state, { unload: true }) : state),
    () => startFault(state, pick(FAULT_NAMES)),
  ];
  return pick(actions)();
};

const randomFlight = (seed, visit, onSegment) => {
  const random = createRng(seed);
  let state = initialState();
  for (let i = 0; i < 25; i += 1) {
    state = run(act(state, random), random() * 15, visit);
    if (onSegment) onSegment(state);
  }
  return state;
};

describe("random flights", () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    it(`flight ${seed} stays sane and settles`, () => {
      const end = randomFlight(seed, assertSane, assertTelemetrySane);
      const idle = settle(end);
      const healthy = isFaulted(idle) ? tryFix(idle, FAULTS[idle.trouble.fault].fix) : idle;
      assert.equal(telemetry(settle(healthy)).status, "Nominal");
    });
  }

  it("are the same every time", () => {
    assert.deepEqual(observableSummary(randomFlight(7)), observableSummary(randomFlight(7)));
  });

  // JS/TS pure-value check: verifies step() and command() never mutate input state.
  // A Rust rewrite using &mut self enforces ownership statically instead.
  it("never change a state they were given", () => {
    const random = createRng(3);
    let state = deepFreeze(initialState());
    for (let i = 0; i < 6000; i += 1) {
      state = deepFreeze(step(i % 600 === 0 ? deepFreeze(act(state, random)) : state));
    }
  });
});

// Two minutes of flight compared against shared JSON fixtures. Note: the 1e-6
// tolerance is calibrated for V8 trig math; a Rust port using libm over 14,400
// Euler steps may need relaxed or per-step tolerance if a threshold shifts by one tick.
const recordedFlight = () => {
  const { stepSeconds, orders } = FIXTURES.recordedFlight;
  let state = initialState();
  const snapshots = [];
  for (const order of orders) {
    state = run(command(state, order), stepSeconds);
    snapshots.push({
      phase: phaseOf(state),
      radius: state.motion.radius,
      angle: state.motion.angle,
      attitude: state.motion.attitude,
      wheelLoad: state.motion.wheelLoad,
    });
  }
  return snapshots;
};

describe("the recorded flight", () => {
  it("is flown the same way again", () => {
    const { stepSeconds, tolerance, snapshots: wanted } = FIXTURES.recordedFlight;
    const flown = recordedFlight();
    assert.equal(flown.length, wanted.length);
    for (let i = 0; i < flown.length; i += 1) {
      const where = `after ${(i + 1) * stepSeconds} s`;
      assert.equal(flown[i].phase, wanted[i].phase, where);
      for (const field of RECORDED_FIELDS) {
        const diff = Math.abs(flown[i][field] - wanted[i][field]);
        assert.ok(diff < tolerance, `${where} ${field}: ${flown[i][field]}, not ${wanted[i][field]}`);
      }
    }
  });
});
