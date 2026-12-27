// Tests for a whole flight, through the mission's public interface. The shared
// fixtures in mission.fixtures.json are plain data, so that a rewrite in another
// language can be checked against them too. Run them with `node --test`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { type Point, type Position, orbitPath as pathOf, project as projectFrom } from "../physics/index.ts";
import { type Command, type Fix, ORBIT_NAMES, POINTINGS, type Pointing } from "../protocol/index.ts";
import { initialHealth, sense } from "../satellite/index.ts";
import { type Readout, formatReadout } from "../ui/format.ts";
import {
  FAULT_NAMES,
  FAULTS,
  type Fault,
  type Mission,
  ORBITS,
  STEP,
  canUnload,
  command,
  consoleView,
  hasAlarm,
  hasSignal,
  initialState as initialMission,
  isFaulted,
  isSettled,
  isSettledOnConsole,
  isWaiting,
  requestFault,
  requested,
  restore as restoreMission,
  save,
  sceneView,
  startFault,
  step,
  watch,
} from "./index.ts";
import { WORLD } from "./state.ts";

type RecordedSnapshot = {
  readonly phase: string;
  readonly radius: number;
  readonly angle: number;
  readonly attitude: number;
  readonly wheelLoad: number;
};

type FaultSnapshot = {
  readonly status: string;
  // What the ground shows at the time.
  readonly locked: boolean;
  readonly alarm: boolean;
  readonly shownAngle: number;
  readonly attitude: number;
  readonly wheelLoad: number;
};

type InvalidStateCase = {
  readonly name: string;
  readonly path: readonly string[];
  readonly value?: unknown;
};

type Fixtures = {
  readonly faults: object;
  readonly recordedFlight: {
    readonly stepSeconds: number;
    readonly tolerance: number;
    readonly orders: readonly Command[];
    readonly snapshots: readonly RecordedSnapshot[];
  };
  readonly recordedSchedule: {
    readonly seed: number;
    readonly calmSteps: readonly number[];
    readonly faults: readonly string[];
  };
  readonly recordedFaults: Readonly<Record<string, readonly FaultSnapshot[]>>;
  readonly invalidRawSaves: Readonly<Record<string, string | null>>;
  readonly invalidStateCases: readonly InvalidStateCase[];
};

const asObject = (value: unknown): object => {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value), "expected JSON object");
  return value;
};

const asNumber = (value: unknown): number => {
  assert.ok(typeof value === "number", "expected number");
  return value;
};

const asBoolean = (value: unknown): boolean => {
  assert.ok(typeof value === "boolean", "expected boolean");
  return value;
};

const asString = (value: unknown): string => {
  assert.ok(typeof value === "string", "expected string");
  return value;
};

const parseCommand = (value: unknown): Command => {
  const obj = asObject(value);
  const orbitRaw: unknown = Reflect.get(obj, "orbit");
  const pointingRaw: unknown = Reflect.get(obj, "pointing");
  const unloadRaw: unknown = Reflect.get(obj, "unload");
  const orbit = orbitRaw === undefined ? undefined : ORBIT_NAMES.find((name) => name === orbitRaw);
  const pointing = pointingRaw === undefined ? undefined : POINTINGS.find((name) => name === pointingRaw);
  assert.ok(orbitRaw === undefined || orbit !== undefined);
  assert.ok(pointingRaw === undefined || pointing !== undefined);
  assert.ok(unloadRaw === undefined || unloadRaw === true);
  return {
    ...(orbit === undefined ? {} : { orbit }),
    ...(pointing === undefined ? {} : { pointing }),
    ...(unloadRaw === undefined ? {} : { unload: true as const }),
  };
};

const parseSnapshot = (value: unknown): RecordedSnapshot => {
  const obj = asObject(value);
  return {
    phase: asString(Reflect.get(obj, "phase")),
    radius: asNumber(Reflect.get(obj, "radius")),
    angle: asNumber(Reflect.get(obj, "angle")),
    attitude: asNumber(Reflect.get(obj, "attitude")),
    wheelLoad: asNumber(Reflect.get(obj, "wheelLoad")),
  };
};

const parseFaultSnapshots = (value: unknown): FaultSnapshot[] => {
  assert.ok(Array.isArray(value), "expected a list of snapshots");
  return value.map((entry: unknown) => {
    const obj = asObject(entry);
    return {
      status: asString(Reflect.get(obj, "status")),
      locked: asBoolean(Reflect.get(obj, "locked")),
      alarm: asBoolean(Reflect.get(obj, "alarm")),
      shownAngle: asNumber(Reflect.get(obj, "shownAngle")),
      attitude: asNumber(Reflect.get(obj, "attitude")),
      wheelLoad: asNumber(Reflect.get(obj, "wheelLoad")),
    };
  });
};

const loadFixtures = (): Fixtures => {
  const root = asObject(JSON.parse(readFileSync(new URL("./mission.fixtures.json", import.meta.url), "utf8")));
  const recorded = asObject(Reflect.get(root, "recordedFlight"));
  const ordersRaw: unknown = Reflect.get(recorded, "orders");
  const snapshotsRaw: unknown = Reflect.get(recorded, "snapshots");
  const schedule = asObject(Reflect.get(root, "recordedSchedule"));
  const calmStepsRaw: unknown = Reflect.get(schedule, "calmSteps");
  const scheduledFaultsRaw: unknown = Reflect.get(schedule, "faults");
  assert.ok(Array.isArray(calmStepsRaw) && Array.isArray(scheduledFaultsRaw));
  const recordedFaults = Object.fromEntries(
    Object.entries(asObject(Reflect.get(root, "recordedFaults"))).map(([fault, value]) => [
      fault,
      parseFaultSnapshots(value),
    ]),
  );
  const invalidCasesRaw: unknown = Reflect.get(root, "invalidStateCases");
  assert.ok(Array.isArray(ordersRaw) && Array.isArray(snapshotsRaw) && Array.isArray(invalidCasesRaw));
  const rawSavesObj = asObject(Reflect.get(root, "invalidRawSaves"));
  const invalidRawSaves: Record<string, string | null> = {};
  for (const key of Object.keys(rawSavesObj)) {
    const val: unknown = Reflect.get(rawSavesObj, key);
    assert.ok(val === null || typeof val === "string");
    invalidRawSaves[key] = val;
  }
  return {
    faults: asObject(Reflect.get(root, "faults")),
    recordedFlight: {
      stepSeconds: asNumber(Reflect.get(recorded, "stepSeconds")),
      tolerance: asNumber(Reflect.get(recorded, "tolerance")),
      orders: ordersRaw.map(parseCommand),
      snapshots: snapshotsRaw.map(parseSnapshot),
    },
    recordedSchedule: {
      seed: asNumber(Reflect.get(schedule, "seed")),
      calmSteps: calmStepsRaw.map(asNumber),
      faults: scheduledFaultsRaw.map(asString),
    },
    recordedFaults,
    invalidRawSaves,
    invalidStateCases: invalidCasesRaw.map((entry: unknown) => {
      const obj = asObject(entry);
      const pathRaw: unknown = Reflect.get(obj, "path");
      const value: unknown = Reflect.get(obj, "value");
      assert.ok(Array.isArray(pathRaw));
      return {
        name: asString(Reflect.get(obj, "name")),
        path: pathRaw.map(asString),
        value,
      };
    }),
  };
};

const FIXTURES = loadFixtures();
// For the tests in which no fault comes by itself, so the seed changes nothing.
const ANY_SEED = 1;
const initialState = (seed: number = ANY_SEED): Mission => initialMission(seed);
const restore = (text: string | null): Mission => restoreMission(text, ANY_SEED);
const FIXES: readonly Fix[] = FAULT_NAMES.map((name) => FAULTS[name].fix);
// Longer than any orbit change, including the wait for a signal.
const MAX_SECONDS = 180;
const RECORDED_FIELDS = ["radius", "angle", "attitude", "wheelLoad"] as const;

const wrap = (angle: number): number => angle - 360 * Math.round(angle / 360);
const telemetry = (state: Mission): Readout => formatReadout(consoleView(state));
const reportedAngle = (state: Mission): number => consoleView(state).telemetry.angle;
// The true error, even while a hung computer repeats an old one.
const pointingError = (state: Mission): number => sense(WORLD, state, state.trouble.fault, 0).pointingError;
const isBurning = (state: Mission): boolean => sceneView(state).engineOn;
const phaseOf = (state: Mission): Mission["flight"]["maneuver"]["phase"] => state.flight.maneuver.phase;
const project = (radius: number, angle: number): Position => projectFrom(WORLD.observer, radius, angle);
const orbitPath = (state: Mission): Point[] => pathOf(WORLD, state.motion);

// Runs for a number of seconds, and shows every state on the way to `visit`.
const run = (state: Mission, seconds: number, visit: (current: Mission) => void = () => {}): Mission => {
  let current = state;
  for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
    current = step(current);
    visit(current);
  }
  return current;
};

const foldUntil = <T>(
  state: Mission,
  initial: T,
  update: (acc: T, current: Mission) => T,
  reached: (current: Mission) => boolean,
  what: string,
): { readonly state: Mission; readonly result: T } => {
  let current = state;
  let acc = initial;
  for (let i = 0; i < MAX_SECONDS / STEP; i += 1) {
    acc = update(acc, current);
    if (reached(current)) return { state: current, result: acc };
    current = step(current);
  }
  return assert.fail(`not within ${MAX_SECONDS} s: ${what}`);
};

const runUntil = (state: Mission, reached: (current: Mission) => boolean, what: string): Mission =>
  foldUntil(state, null, () => null, reached, what).state;

const settle = (state: Mission): Mission => runUntil(state, isSettled, "settled");
const settleOnConsole = (state: Mission): Mission => runUntil(state, isSettledOnConsole, "settled on the console");
const fly = (state: Mission, order: Command): Mission => settle(command(state, order));
const loseSignal = (state: Mission): Mission => runUntil(state, (s) => !hasSignal(s), "signal lost");
const causeFault = (fault: Fault, state: Mission = initialState()): Mission => {
  const ready = runUntil(state, (s) => isSettled(s) && hasSignal(s), "ready for a fault");
  const faulted = startFault(ready, fault);
  assert.equal(faulted.trouble.fault, fault);
  return faulted;
};

const tryFix = (state: Mission, fix: Fix): Mission => {
  const sent = command(state, { fix });
  // When sent without a signal after a prior failed fix, top-level fixResult
  // stays "failed" until signal returns and the pending fix is delivered.
  const delivered = isWaiting(sent) ? step(runUntil(sent, hasSignal, `signal for ${fix}`)) : sent;
  return runUntil(delivered, (s) => s.trouble.fixResult !== "none", `result of ${fix}`);
};

// Bounded by maxDepth: simulation states are shallow, acyclic plain records.
const deepFreeze = <T>(value: T, maxDepth = 10): T => {
  assert.ok(maxDepth >= 0, "state nesting exceeded depth bound");
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child, maxDepth - 1);
  }
  return value;
};

// Distance from point p to line segment a-b, to test orbit rings independent of point count.
const pointToSegment = (p: Point, a: Point, b: Point): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

const distanceToRing = (point: Point, ring: readonly Point[]): number => {
  let best = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    best = Math.min(best, pointToSegment(point, ring[i]!, ring[(i + 1) % ring.length]!));
  }
  return best;
};

const observableSummary = (state: Mission) => ({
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
const assertTelemetrySane = (state: Mission): void => {
  const readout = telemetry(state);
  for (const [field, text] of Object.entries(readout)) {
    assert.equal(typeof text, "string", `${field} is not a string`);
    assert.ok(!text.includes("NaN") && !text.includes("Infinity"), `${field} is ${text}`);
  }
};

const assertSane = (state: Mission): void => {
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
    const until = (state: Mission, visible: boolean): number => {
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
    const checks: readonly (readonly [Mission, boolean])[] = [
      [start, false],
      [lost, true],
    ];
    for (const [state, visible] of checks) {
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

    const faulted = run(causeFault("stoppedWheel"), 1);
    assert.equal(telemetry(faulted).status, "Safe mode");
  });
});

describe("commands", () => {
  for (const from of ORBIT_NAMES) {
    for (const to of ORBIT_NAMES.filter((name) => name !== from)) {
      it(`changes from the ${from} to the ${to} orbit in two burns`, () => {
        const start = fly(initialState(), { orbit: from });
        type BurnTrack = { readonly burns: number; readonly lastBurnPhase: string | null };
        const { state: end, result } = foldUntil<BurnTrack>(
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
  const expectedAttitude: Readonly<Record<Pointing, (state: Mission) => number>> = {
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
      const other = POINTINGS.find((name) => name !== pointing)!;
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

    const fired: number[] = [];
    run(command(start, { unload: true }), 1, (state) => {
      const jets = sceneView(state).jets;
      if (typeof jets === "number") fired.push(jets);
    });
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
      assert.equal(telemetry(settleOnConsole(cured)).status, "Nominal");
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
    const safeSun = run(faulted, 10);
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
    // The ground works out the countdown by itself, so that one still runs.
    const { next: shownNext, ...shown } = telemetry(later);
    const { next: startNext, ...before } = telemetry(start);
    assert.deepEqual(shown, before);
    assert.notEqual(shownNext, startNext);
    assert.ok(later.motion.angle > start.motion.angle + 90);
    assert.ok(later.motion.wheelLoad > start.motion.wheelLoad);
    assert.equal(telemetry(later).signal, "Locked");
    assert.equal(telemetry(loseSignal(start)).signal, "Lost");

    const cured = tryFix(later, "reboot");
    assert.equal(reportedAngle(cured), cured.motion.angle);
    assert.ok(reportedAngle(run(cured, 1)) > reportedAngle(cured));
  });

  it("hungComputer lets the wheels fill, then slowly drifts until the reboot", () => {
    const full = runUntil(causeFault("hungComputer"), (s) => s.motion.wheelLoad >= 1, "full wheels");
    assert.ok(pointingError(full) < 2);
    const drifting = run(full, 20);
    assert.ok(Math.abs(drifting.motion.attitudeRate + 4) < 0.01, `attitudeRate is ${drifting.motion.attitudeRate}`);
    assert.ok(pointingError(drifting) > 45);

    const cured = settleOnConsole(tryFix(drifting, "reboot"));
    assert.ok(pointingError(cured) < 2);
    assert.ok(cured.motion.wheelLoad < 0.2, `wheel load is ${cured.motion.wheelLoad}`);
  });

  it("deadRadio loses the signal in plain view", () => {
    const start = step(causeFault("deadRadio"));
    assert.ok(hasSignal(start));
    assert.equal(telemetry(start).signal, "Lost");
    assert.equal(telemetry(start).next, "Unknown");
  });

  it("start only from quiet flight in view", () => {
    const quiet = initialState();
    const burning = runUntil(command(quiet, { orbit: "low" }), isBurning, "burning");
    const states: Readonly<Record<string, Mission>> = {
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

const isSafe = (state: Mission): boolean => state.flight.health.safeMode;
const isFrozen = (fault: Fault): boolean => fault === "hungComputer";
const readyFacing = (pointing: Pointing): Mission =>
  runUntil(fly(initialState(), { pointing }), (s) => isSettled(s) && hasSignal(s), "ready for a fault");

describe("safe mode", () => {
  for (const pointing of POINTINGS) {
    for (const fault of FAULT_NAMES.filter((name) => !isFrozen(name))) {
      it(`starts within a second of ${fault} while facing ${pointing}, and lasts until the repair`, () => {
        const noticed = run(causeFault(fault, readyFacing(pointing)), 1);
        assert.ok(isSafe(noticed));
        // Long enough to fill the wheels, which hides the change in load.
        const later = run(noticed, 90, (state) => {
          assert.ok(isSafe(state));
          // Only a dead radio leaves the jets and wheels fit to use.
          if (fault !== "deadRadio") assert.equal(state.flight.jets, 0);
        });
        const repaired = tryFix(later, FAULTS[fault].fix);
        assert.ok(!isFaulted(repaired));
        assert.ok(isSafe(repaired), "it takes good readings to leave, not the repair itself");
        const end = settle(repaired);
        assert.ok(!isSafe(end));
        assert.equal(end.flight.pointing, pointing);
        run(end, 60, (state) => assert.ok(!isSafe(state)));
      });
    }
  }

  it("never starts with a hung computer, which cannot notice anything", () => {
    run(causeFault("hungComputer"), 60, (state) => assert.ok(!isSafe(state)));
  });

  it("never starts without a fault, whatever the visitor orders", () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const random = createRng(seed);
      let state = initialState();
      for (let i = 0; i < 25; i += 1) {
        const acted = act(state, random);
        state = run(isFaulted(acted) ? state : acted, random() * 15, (s) =>
          // Not even for one step: the computer predicts normal flight exactly.
          assert.ok(!isSafe(s) && s.flight.health.doubtSeconds === 0 && !hasAlarm(s), `seed ${seed}`),
        );
      }
    }
  });

  it("starts even if the wheels were just being unloaded", () => {
    const nearlyFull = runUntil(
      initialState(),
      (s) => s.motion.wheelLoad > 0.79 && isSettled(s) && hasSignal(s),
      "nearly full wheels",
    );
    assert.ok(isSafe(run(causeFault("stuckJet", nearlyFull), 1)));
  });

  it("still unloads the wheels with a dead radio, and stays on target", () => {
    let unloads = 0;
    run(causeFault("deadRadio", readyFacing("sun")), 180, (state) => {
      if (state.flight.jets !== 0) unloads += 1;
      assert.ok(state.motion.wheelLoad < 0.81, `wheel load is ${state.motion.wheelLoad}`);
      assert.ok(pointingError(state) < 2);
    });
    assert.ok(unloads > 0);
  });

  it("unloads with a dead radio even while it holds back an orbit change", () => {
    const held = run(command(run(causeFault("deadRadio"), 0.1), { orbit: "high" }), 180, (state) =>
      assert.ok(state.motion.wheelLoad < 0.81, `wheel load is ${state.motion.wheelLoad}`),
    );
    assert.equal(phaseOf(held), "align");
  });

  it("holds an orbit change ordered just before safe mode, and finishes it after repair", () => {
    const ordered = command(run(causeFault("stuckJet", readyFacing("sun")), 0.1), { orbit: "high" });
    const aligning = step(ordered);
    assert.equal(phaseOf(aligning), "align");
    const held = run(aligning, 10, (s) => assert.ok(!isBurning(s)));
    assert.ok(isSafe(held));
    assert.equal(phaseOf(held), "align");
    const finished = settleOnConsole(tryFix(held, "closeValves"));
    assert.ok(!isSafe(finished));
    assert.ok(Math.abs(finished.motion.radius - 160) < 1);
  });
});

describe("the ground station's view", () => {
  it("freezes at the last frame behind the planet, while the satellite flies on", () => {
    const lost = loseSignal(command(initialState(), { orbit: "high" }));
    const shown = consoleView(lost);
    const later = run(lost, 1);
    assert.ok(!hasSignal(later));
    assert.deepEqual(consoleView(later).telemetry, shown.telemetry);
    assert.equal(consoleView(later).altitude, shown.altitude);
    assert.notEqual(sceneView(later).position.x, sceneView(lost).position.x);
    const back = runUntil(later, hasSignal, "signal back");
    assert.deepEqual(consoleView(back).telemetry, back.frame);
  });

  it("depends on nothing the station has not received", () => {
    const { ground } = run(causeFault("stuckJet"), 5);
    const elsewhere = { ...run(command(initialState(), { orbit: "low" }), 50), ground };
    const broken = { ...run(causeFault("deadRadio"), 9), ground };
    assert.deepEqual(consoleView(elsewhere), consoleView(broken));
    assert.equal(hasAlarm(elsewhere), hasAlarm(broken));
    assert.equal(canUnload(elsewhere), canUnload(broken));
  });

  // Long enough for a fault that starts just before the satellite goes behind the
  // planet: some patience, the time out of view, and patience again.
  const MAX_NOTICE_SECONDS = 7.5;
  for (const orbit of ORBIT_NAMES) {
    for (const fault of FAULT_NAMES) {
      it(`raises the alarm for ${fault} in the ${orbit} orbit, and drops it after the repair`, () => {
        const start = fly(initialState(), { orbit });
        for (let wait = 0; wait < 30; wait += 3) {
          const broken = causeFault(fault, run(start, wait));
          assert.ok(!hasAlarm(step(broken)), "nobody can tell at once");
          const alarmed = run(broken, MAX_NOTICE_SECONDS);
          assert.ok(hasAlarm(alarmed), `started ${wait} s later`);
          const still = run(alarmed, 30, (state) => assert.ok(hasAlarm(state)));
          const end = settleOnConsole(tryFix(still, FAULTS[fault].fix));
          assert.ok(!hasAlarm(end));
          assert.ok(!isFaulted(end));
        }
      });
    }
  }

  it("notices a dead radio even if an orbit was ordered just before", () => {
    const sent = command(run(causeFault("deadRadio"), 0.2), { orbit: "high" });
    assert.ok(hasAlarm(run(sent, 6.5)));
  });

  it("ignores a fix that comes after the repair", () => {
    const repaired = tryFix(run(causeFault("stuckJet"), 5), "closeValves");
    assert.ok(hasAlarm(repaired) && !isFaulted(repaired));
    const again = command(repaired, { fix: "reboot" });
    assert.equal(requested(again).fix, null);
    assert.equal(again.trouble.fixResult, "worked");
  });

  it("starts no fault until the alarm for the last one is over", () => {
    const quiet = initialState();
    const alarmed = { ...quiet, ground: { ...quiet.ground, alarm: true } };
    assert.equal(startFault(alarmed, "stuckJet"), alarmed);
  });

  it("delivers an order that waited before one sent the moment the signal is back", () => {
    const waiting = command(loseSignal(initialState()), { pointing: "planet" });
    const back = runUntil(waiting, hasSignal, "signal back");
    assert.equal(step(command(back, { pointing: "travel" })).flight.pointing, "travel");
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
    assert.ok(hidden.flight.health.safeMode);
    const restored = restore(save(command(hidden, { fix: "reboot" })));
    assert.ok(!restored.flight.health.safeMode);
    assert.ok(!isFaulted(restored));
    assert.ok(!isWaiting(restored));
    assert.equal(telemetry(settleOnConsole(restored)).status, "Nominal");
  });

  const good = initialState();
  for (const [name, text] of Object.entries(FIXTURES.invalidRawSaves)) {
    it(`start over from ${name}`, () => assert.deepEqual(observableSummary(restore(text)), observableSummary(good)));
  }

  // Without this, every case below would pass even if all saves were refused.
  it("come back unchanged from a save with nothing wrong", () => {
    const flown = run(command(initialState(), { orbit: "high" }), 7);
    const { frame, ground, ...rest } = restore(save(flown));
    assert.deepEqual(rest, {
      motion: flown.motion,
      trouble: flown.trouble,
      flight: { ...flown.flight, health: initialHealth(flown.motion) },
      schedule: initialState().schedule,
    });
    // The station starts from a new frame, with the same readings in it.
    assert.deepEqual(frame, { ...flown.frame, frameNumber: 0 });
    assert.deepEqual(ground.frame, frame);
    assert.deepEqual(requested(flown), requested({ ...flown, ground }));
  });

  for (const { name, path, value } of FIXTURES.invalidStateCases) {
    it(`start over from ${name}`, () => {
      // Differs from a new flight, so that starting over shows.
      const candidate = asObject(JSON.parse(save(run(good, 5))));
      const parent = path.slice(0, -1).reduce<object>((node, key) => asObject(Reflect.get(node, key)), candidate);
      const leaf = path.at(-1)!;
      if (value === undefined) Reflect.deleteProperty(parent, leaf);
      else Reflect.set(parent, leaf, value);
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
const createRng = (seed: number): (() => number) => {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
};

// One visitor action, limited to what main.ts allows in this state.
const act = (state: Mission, random: () => number): Mission => {
  const pick = <T>(choices: readonly T[]): T => choices[Math.floor(random() * choices.length)]!;
  if (isFaulted(state)) {
    return requested(state).fix === null ? command(state, { fix: pick(FIXES) }) : state;
  }
  const actions: readonly (() => Mission)[] = [
    () => command(state, { orbit: pick(ORBIT_NAMES) }),
    () => command(state, { pointing: pick(POINTINGS) }),
    () => (canUnload(state) ? command(state, { unload: true }) : state),
    () => startFault(state, pick(FAULT_NAMES)),
  ];
  return pick(actions)();
};

const randomFlight = (
  seed: number,
  visit?: (current: Mission) => void,
  onSegment?: (current: Mission) => void,
): Mission => {
  const random = createRng(seed);
  let state = initialState();
  for (let i = 0; i < 25; i += 1) {
    state = run(act(state, random), random() * 15, visit);
    if (onSegment !== undefined) onSegment(state);
  }
  return state;
};

describe("random flights", () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    it(`flight ${seed} stays sane and settles`, () => {
      const end = randomFlight(seed, assertSane, assertTelemetrySane);
      const idle = settle(end);
      const activeFault = idle.trouble.fault;
      const healthy = activeFault !== null ? tryFix(idle, FAULTS[activeFault].fix) : idle;
      assert.equal(telemetry(settleOnConsole(healthy)).status, "Nominal");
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

type Input = {
  // Counted in steps from the start of the mission.
  readonly at: number;
  readonly order?: Command;
  readonly watched?: boolean;
  readonly wantsFault?: true;
};

const apply = (state: Mission, { order, watched, wantsFault }: Input): Mission => {
  const seen = watched === undefined ? state : watch(state, watched);
  const asked = wantsFault === undefined ? seen : requestFault(seen);
  return order === undefined ? asked : command(asked, order);
};

// A whole mission from nothing but its seed and what the visitor did.
const replay = (seed: number, inputs: readonly Input[], steps: number): Mission => {
  let state = initialState(seed);
  for (let i = 0; i < steps; i += 1) {
    for (const input of inputs) if (input.at === i) state = apply(state, input);
    state = step(state);
  }
  return state;
};

const engaged = (seed: number): Mission => command(watch(initialState(seed), true), { pointing: "planet" });
const nextFault = (state: Mission): Mission => runUntil(state, isFaulted, "a fault");
const calmSecondsOf = (state: Mission): number => {
  const { calmSteps } = state.schedule;
  assert.ok(calmSteps !== null, "nothing is scheduled");
  return calmSteps * STEP;
};

describe("faults that come by themselves", () => {
  it("never do before the first flight command", () => {
    run(watch(initialState(), true), 300, (state) => assert.ok(!isFaulted(state)));
    assert.equal(command(initialState(), { fix: "reboot" }).schedule.calmSteps, null);
  });

  for (const order of [{ orbit: "high" }, { pointing: "planet" }, { unload: true }] satisfies Command[]) {
    it(`are scheduled by ${JSON.stringify(order)}, sent with or without a signal`, () => {
      assert.ok(calmSecondsOf(command(initialState(), order)) >= 50);
      assert.ok(calmSecondsOf(command(loseSignal(initialState()), order)) >= 50);
    });
  }

  it("are not put off by more commands", () => {
    const later = run(engaged(1), 10);
    assert.deepEqual(command(later, { orbit: "high" }).schedule, later.schedule);
  });

  it("leave 50 to 100 s of calm, and use the whole range", () => {
    const calms = Array.from({ length: 300 }, (_, seed) => calmSecondsOf(engaged(seed)));
    assert.ok(calms.every((seconds) => seconds >= 50 && seconds <= 100));
    assert.ok(Math.min(...calms) < 52 && Math.max(...calms) > 98);
  });

  it("come on the very step the calm ends, when flight is quiet and in view", () => {
    const stepsLate = Array.from({ length: 10 }, (_, seed) => {
      const start = engaged(seed);
      let steps = 0;
      const broken = runUntil(
        start,
        (state) => {
          if (!isFaulted(state)) steps += 1;
          return isFaulted(state);
        },
        "a fault",
      );
      assert.ok(hasSignal(broken), `seed ${seed}`);
      assert.equal(broken.schedule.calmSteps, null);
      return steps - start.schedule.calmSteps!;
    });
    assert.ok(stepsLate.every((late) => late >= 0));
    assert.ok(stepsLate.includes(0));
  });

  it("wait for an orbit change to finish", () => {
    const start = requestFault(command(watch(initialState(), true), { orbit: "high" }));
    const broken = nextFault(start);
    assert.equal(phaseOf(broken), "circular");
    assert.equal(broken.flight.targetRadius, ORBITS.high);
    assert.ok(Math.abs(broken.motion.radius - ORBITS.high) < 1);
  });

  it("wait while nobody has the controls open", () => {
    const closed = watch(engaged(1), false);
    const later = run(closed, 200, (state) => assert.ok(!isFaulted(state)));
    assert.deepEqual(later.schedule, closed.schedule);
    assert.ok(isFaulted(nextFault(watch(later, true))));
    const requested = run(requestFault(closed), 60);
    assert.ok(!isFaulted(requested));
  });

  it("follow a repair after a new calm, and never repeat the last fault", () => {
    for (let seed = 1; seed <= 10; seed += 1) {
      let broken = nextFault(engaged(seed));
      for (let i = 0; i < 4; i += 1) {
        const previous = broken.trouble.fault!;
        const repaired = tryFix(broken, FAULTS[previous].fix);
        assert.ok(calmSecondsOf(repaired) >= 50, `seed ${seed}`);
        broken = nextFault(repaired);
        assert.notEqual(broken.trouble.fault, previous, `seed ${seed}`);
      }
    }
  });

  it("can be any of the faults", () => {
    const first = Array.from({ length: 40 }, (_, seed) => nextFault(requestFault(engaged(seed))).trouble.fault);
    assert.equal(new Set(first).size, FAULT_NAMES.length);
  });

  it("come at once on request, but one at a time", () => {
    const broken = nextFault(requestFault(watch(initialState(), true)));
    assert.ok(broken.motion.angle - initialState().motion.angle < 1);
    assert.equal(requestFault(broken), broken);
  });

  // Whole numbers only, so any engine or language must match them exactly.
  it("follow the recorded schedule for its seed", () => {
    const { seed, calmSteps, faults } = FIXTURES.recordedSchedule;
    let state = engaged(seed);
    const flown: { calmSteps: number | null; fault: string | null }[] = [];
    for (let i = 0; i < calmSteps.length; i += 1) {
      const calm = state.schedule.calmSteps;
      const broken = nextFault(state);
      const { fault } = broken.trouble;
      flown.push({ calmSteps: calm, fault });
      const fixing = command(runUntil(broken, hasSignal, "a signal"), { fix: FAULTS[fault!].fix });
      state = runUntil(fixing, (current) => !isFaulted(current), "a repair");
    }
    assert.deepEqual(
      flown,
      calmSteps.map((steps, i) => ({ calmSteps: steps, fault: faults[i]! })),
    );
  });
});

describe("a replayed mission", () => {
  const inputs: readonly Input[] = [
    { at: 10, watched: true },
    { at: 600, order: { orbit: "high" } },
    { at: 4000, watched: false },
    { at: 5000, watched: true, order: { pointing: "planet" } },
    { at: 6000, wantsFault: true },
    ...FIXES.map((fix, i) => ({ at: 12_000 + 6000 * i, order: { fix } })),
  ];
  const STEPS = 60_000;

  it("ends in exactly the same state for the same seed and inputs", () => {
    const end = replay(7, inputs, STEPS);
    assert.ok(end.trouble.recoveries > 0, "the replay should include a repair");
    assert.deepEqual(replay(7, inputs, STEPS), end);
  });

  it("differs for another seed", () => {
    assert.notEqual(JSON.stringify(replay(8, inputs, STEPS)), JSON.stringify(replay(7, inputs, STEPS)));
  });
});

// Two minutes of flight compared against shared JSON fixtures. Note: the 1e-6
// tolerance is calibrated for V8 trig math; a Rust port using libm over 14,400
// Euler steps may need relaxed or per-step tolerance if a threshold shifts by one tick.
const recordedFlight = (): RecordedSnapshot[] => {
  const { stepSeconds, orders } = FIXTURES.recordedFlight;
  let state = initialState();
  const snapshots: RecordedSnapshot[] = [];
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
      const actual = flown[i]!;
      const expected = wanted[i]!;
      const where = `after ${(i + 1) * stepSeconds} s`;
      assert.equal(actual.phase, expected.phase, where);
      for (const field of RECORDED_FIELDS) {
        const diff = Math.abs(actual[field] - expected[field]);
        assert.ok(diff < tolerance, `${where} ${field}: ${actual[field]}, not ${expected[field]}`);
      }
    }
  });
});

const faultSnapshot = (state: Mission): FaultSnapshot => ({
  status: state.frame.status,
  locked: consoleView(state).locked,
  alarm: hasAlarm(state),
  shownAngle: reportedAngle(state),
  attitude: state.motion.attitude,
  wheelLoad: state.motion.wheelLoad,
});

// Each fault from the same start, facing the planet: before the computer can have
// noticed, in safe mode, with full wheels where they fill, and after the repair.
const recordedFault = (fault: Fault): FaultSnapshot[] => {
  const early = run(causeFault(fault, readyFacing("planet")), 0.25);
  const noticed = run(early, 2.75);
  const late = run(noticed, 9);
  const repaired = run(command(late, { fix: FAULTS[fault].fix }), 20);
  return [early, noticed, late, repaired].map(faultSnapshot);
};

describe("the recorded faults", () => {
  it("cover every fault", () => {
    assert.deepEqual(Object.keys(FIXTURES.recordedFaults), [...FAULT_NAMES]);
  });

  for (const fault of FAULT_NAMES) {
    it(`fly the same way again with ${fault}`, () => {
      const { tolerance } = FIXTURES.recordedFlight;
      const wanted = FIXTURES.recordedFaults[fault]!;
      const flown = recordedFault(fault);
      assert.equal(flown.length, wanted.length);
      for (const [i, actual] of flown.entries()) {
        const expected = wanted[i]!;
        assert.equal(actual.status, expected.status, `snapshot ${i}`);
        assert.equal(actual.locked, expected.locked, `snapshot ${i}`);
        assert.equal(actual.alarm, expected.alarm, `snapshot ${i}`);
        for (const field of ["shownAngle", "attitude", "wheelLoad"] as const) {
          const diff = Math.abs(actual[field] - expected[field]);
          assert.ok(diff < tolerance, `snapshot ${i} ${field}: ${actual[field]}, not ${expected[field]}`);
        }
      }
    });
  }
});
