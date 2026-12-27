// Tests for the flight computer by itself, with sensor readings made up here. The
// point is what it can know: only readings, never the fault behind them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type Motion, STEP, type World } from "../physics/index.ts";
import { type Flight, type Sensors, fly, initialFlight, report } from "./flightSoftware.ts";

const WORLD: World = { planet: { radius: 66, gravity: 172_000 }, observer: { tilt: 0.3, roll: -18 } };
const QUIET: Motion = {
  radius: 136,
  radialSpeed: 0,
  momentum: Math.sqrt(WORLD.planet.gravity * 136),
  angle: 45,
  attitude: 0,
  attitudeRate: 0,
  wheelLoad: 0.3,
};

// Flies on readings that follow the computer's own expectations, changed by `spoil`.
const flyOn = (start: Flight, seconds: number, spoil: (sensors: Sensors, step: number) => Sensors): Flight => {
  let flight = start;
  for (let i = 0; i < Math.round(seconds / STEP); i += 1) {
    const { expectedLoad, expectedRate } = flight.health;
    const good: Sensors = {
      ...QUIET,
      wheelLoad: expectedLoad,
      attitudeRate: expectedRate,
      jetsFiring: false,
      transmitterFailed: false,
    };
    ({ flight } = fly(WORLD, flight, spoil(good, i)));
  }
  return flight;
};
const quiet = (): Flight => initialFlight(QUIET);
const isSafe = ({ health }: Flight): boolean => health.safeMode;

const glitch = (s: Sensors, i: number): Sensors => (i % 60 < 50 ? { ...s, wheelLoad: s.wheelLoad + 0.01 } : s);
const failed = (s: Sensors): Sensors => ({ ...s, transmitterFailed: true });

describe("the flight computer", () => {
  it("stays out of safe mode while the readings are as expected", () => {
    assert.ok(!isSafe(flyOn(quiet(), 10, (sensors) => sensors)));
  });

  const oddities: Readonly<Record<string, (sensors: Sensors) => Sensors>> = {
    "wheels that fill too fast": (s) => ({ ...s, wheelLoad: s.wheelLoad + 0.1 * STEP }),
    "wheels that do not fill": (s) => ({ ...s, wheelLoad: s.wheelLoad - 0.012 * STEP }),
    "a turn it did not order": (s) => ({ ...s, attitudeRate: s.attitudeRate + 0.2 }),
    "a turn it did not order, with full wheels": (s) => ({ ...s, wheelLoad: 1, attitudeRate: s.attitudeRate - 0.2 }),
    "a failed transmitter": (s) => ({ ...s, transmitterFailed: true }),
  };
  for (const [name, spoil] of Object.entries(oddities)) {
    it(`enters safe mode for ${name}, but only once it lasts`, () => {
      assert.ok(!isSafe(flyOn(quiet(), 0.4, spoil)));
      const safe = flyOn(quiet(), 0.6, spoil);
      assert.ok(isSafe(safe));
      // And it leaves again once the readings stay good.
      assert.ok(isSafe(flyOn(safe, 0.4, (sensors) => sensors)));
      assert.ok(!isSafe(flyOn(safe, 0.6, (sensors) => sensors)));
    });
  }

  it("ignores short glitches, however many", () => {
    assert.ok(!isSafe(flyOn(quiet(), 20, glitch)));
  });

  it("is not surprised by full wheels that stop filling", () => {
    const fullSafe = flyOn(initialFlight({ ...QUIET, wheelLoad: 1 }), 0.6, failed);
    assert.ok(isSafe(fullSafe));
    assert.ok(!isSafe(flyOn(fullSafe, 0.6, (s) => ({ ...s, wheelLoad: Math.min(1, s.wheelLoad) }))));
  });

  it("starts no orbit change in safe mode", () => {
    const safe = flyOn(quiet(), 1, failed);
    assert.equal(flyOn({ ...safe, orbit: "high" }, 5, failed).maneuver.phase, "circular");
  });

  it("holds an aligned orbit change and aims at the sun in safe mode", () => {
    const aligning = flyOn({ ...quiet(), orbit: "high" }, STEP, (sensors) => sensors);
    assert.equal(aligning.maneuver.phase, "align");
    const safe = flyOn(aligning, 1, failed);
    assert.ok(isSafe(safe));
    assert.equal(safe.maneuver.phase, "align");
    // Even if sensors happen to line up with the burn direction, safe mode will not burn.
    const { flight, actuators } = fly(WORLD, safe, {
      ...QUIET,
      attitude: 0,
      wheelLoad: safe.health.expectedLoad,
      attitudeRate: safe.health.expectedRate,
      jetsFiring: false,
      transmitterFailed: true,
    });
    assert.equal(flight.maneuver.phase, "align");
    assert.ok("holdRadius" in actuators.orbit);
    assert.equal(
      report(WORLD, flight, { ...QUIET, attitude: 0, jetsFiring: false, transmitterFailed: true }, 1).pointingError,
      0,
    );
  });

  it("reports what the sensors read, right or wrong", () => {
    const sensors: Sensors = { ...QUIET, wheelLoad: 0.77, attitude: 30, jetsFiring: true, transmitterFailed: false };
    const frame = report(WORLD, quiet(), sensors, 7);
    assert.equal(frame.frameNumber, 7);
    assert.equal(report(WORLD, { ...quiet(), targetRadius: 160 }, sensors, 7).targetRadius, 160);
    assert.equal(frame.wheelLoad, 0.77);
    assert.equal(frame.pointingError, 30);
    assert.equal(frame.jetsFiring, true);
  });
});
