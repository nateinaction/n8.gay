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

  it("expects full wheels to let the satellite drift, but no faster than that", () => {
    const start = initialFlight({ ...QUIET, wheelLoad: 1 });
    const full: Sensors = { ...QUIET, wheelLoad: 1, jetsFiring: false, transmitterFailed: false };
    const { flight, actuators } = fly(WORLD, start, full);
    assert.ok(!actuators.unload);
    assert.ok(flight.health.expectedRate < 0 && flight.health.expectedRate > -0.1);
  });

  const nearlyFull = initialFlight({ ...QUIET, wheelLoad: 0.79 });
  const unloadsIn = (seconds: number, spoil: (sensors: Sensors, step: number) => Sensors): boolean => {
    let unloaded = false;
    flyOn(nearlyFull, seconds, (sensors, i) => {
      unloaded ||= i > 1 / STEP && sensors.wheelLoad < 0.7;
      return spoil(sensors, i);
    });
    return unloaded;
  };

  it("unloads in safe mode while the satellite still moves as expected", () => {
    assert.ok(unloadsIn(10, failed));
  });

  it("unloads in safe mode before an orbit change, but never during one", () => {
    const start = initialFlight({ ...QUIET, wheelLoad: 0.9 });
    const unloadsDuring = (phase: "align" | "firstBurn" | "coast"): boolean => {
      const flight: Flight = {
        ...start,
        targetRadius: 160,
        maneuver: { phase, direction: 1 },
        unloading: true,
        health: { ...start.health, safeMode: true, steadySeconds: 0.5 },
      };
      const wheelLoad = start.health.expectedLoad;
      const sensors: Sensors = { ...QUIET, wheelLoad, jetsFiring: false, transmitterFailed: true };
      return fly(WORLD, flight, sensors).actuators.unload;
    };
    assert.ok(unloadsDuring("align"));
    assert.ok(!unloadsDuring("firstBurn"));
    assert.ok(!unloadsDuring("coast"));
  });

  it("does not fire the jets in safe mode when the satellite moves oddly", () => {
    let flight = flyOn(nearlyFull, 1, (s) => ({ ...s, attitudeRate: s.attitudeRate + 0.2 }));
    assert.ok(isSafe(flight));
    for (let i = 0; i < 20 / STEP; i += 1) {
      const { expectedLoad, expectedRate } = flight.health;
      // Good for a moment now and then, which is not enough to trust the jets.
      const attitudeRate = expectedRate + (i % 60 < 50 ? 0 : 0.2);
      const next = fly(WORLD, flight, {
        ...QUIET,
        wheelLoad: expectedLoad,
        attitudeRate,
        jetsFiring: false,
        transmitterFailed: true,
      });
      assert.ok(!next.actuators.unload);
      ({ flight } = next);
    }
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
