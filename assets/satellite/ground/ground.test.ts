// Tests for the ground station by itself, fed made-up frames and silence.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { STEP, type World, circularMomentum } from "../physics/index.ts";
import type { Telemetry } from "../protocol/index.ts";
import { type Ground, initialGround, listen, markSent, predictSignalChange, queue } from "./index.ts";

// Seen edge-on, so the satellite is hidden for a while around 270 degrees.
const WORLD: World = { planet: { radius: 60, gravity: 100_000 }, observer: { tilt: 0, roll: 0 } };
const RADIUS = 130;
const HIDDEN_ANGLE = 270;
// Beside the planet's edge, but too close to it to be sure.
const EDGE_ANGLE = 270 + (Math.asin(63 / RADIUS) * 180) / Math.PI;

const frameAt = (angle: number, changes: Partial<Telemetry> = {}): Telemetry => ({
  frameNumber: 1,
  targetRadius: RADIUS,
  radius: RADIUS,
  radialSpeed: 0,
  momentum: circularMomentum(WORLD.planet, RADIUS),
  angle,
  status: "nominal",
  jetsFiring: false,
  pointingError: 0,
  wheelLoad: 0.3,
  ...changes,
});
const stationAt = (angle: number, changes?: Partial<Telemetry>): Ground =>
  initialGround(WORLD, frameAt(angle, changes), { orbit: "middle", pointing: "sun" });

const hear = (ground: Ground, received: Telemetry | null, seconds: number): Ground => {
  let current = ground;
  for (let i = 0; i < Math.round(seconds / STEP); i += 1) current = listen(WORLD, current, received);
  return current;
};

describe("the ground station", () => {
  it("shows a new frame, and keeps it through silence", () => {
    const heard = listen(WORLD, stationAt(80), frameAt(90, { frameNumber: 2, wheelLoad: 0.5 }));
    assert.equal(heard.frame.wheelLoad, 0.5);
    assert.ok(heard.locked);
    const silent = hear(heard, null, 1);
    assert.ok(!silent.locked);
    assert.deepEqual(silent.frame, heard.frame);
  });

  it("raises the alarm when the satellite reports safe mode, and drops it when that ends", () => {
    const safe = listen(WORLD, stationAt(80), frameAt(90, { frameNumber: 2, status: "safeMode" }));
    assert.ok(safe.alarm);
    assert.ok(!listen(WORLD, safe, frameAt(90, { frameNumber: 3 })).alarm);
  });

  it("raises the alarm when one frame keeps repeating", () => {
    const start = stationAt(80);
    assert.ok(!hear(start, start.frame, 1.4).alarm);
    const stuck = hear(start, start.frame, 1.6);
    assert.ok(stuck.alarm);
    assert.ok(stuck.locked);
    assert.ok(!listen(WORLD, stuck, frameAt(90, { frameNumber: 2 })).alarm);
  });

  it("raises the alarm when the satellite is silent in plain view", () => {
    assert.ok(!hear(stationAt(80), null, 1.4).alarm);
    assert.ok(hear(stationAt(80), null, 1.6).alarm);
  });

  it("expects silence behind the planet and close beside it", () => {
    for (const angle of [HIDDEN_ANGLE, EDGE_ANGLE - 40]) {
      const quiet = hear(stationAt(angle), null, 1);
      assert.equal(quiet.overdueSeconds, 0, `at ${angle}`);
    }
    // In view, but only just.
    const edge = hear(stationAt(EDGE_ANGLE - 0.5), null, STEP);
    assert.equal(predictSignalChange(WORLD, edge), "unknown");
    assert.equal(edge.overdueSeconds, 0);
  });

  it("keeps the alarm on behind the planet", () => {
    const alarmed = hear(stationAt(200), null, 1.6);
    let hiddenSteps = 0;
    let current = alarmed;
    for (let i = 0; i < 10 / STEP; i += 1) {
      current = listen(WORLD, current, null);
      if (predictSignalChange(WORLD, current) !== "unknown") hiddenSteps += 1;
      assert.ok(current.alarm);
    }
    assert.ok(hiddenSteps > 0);
  });

  it("starts its patience over after time behind the planet", () => {
    const early = hear(stationAt(200), null, 1);
    assert.ok(early.overdueSeconds > 0);
    let current = early;
    for (let i = 0; i < 4 / STEP && predictSignalChange(WORLD, current) === "unknown"; i += 1) {
      current = listen(WORLD, current, null);
    }
    assert.notEqual(predictSignalChange(WORLD, current), "unknown");
    assert.equal(current.overdueSeconds, 0);
  });

  it("is not calmed by an old frame", () => {
    const start = stationAt(80);
    const alarmed = hear(start, null, 1.6);
    assert.ok(listen(WORLD, alarmed, start.frame).alarm);
  });

  it("gives a satellite that may have changed orbit more time", () => {
    const ordered = markSent(queue(stationAt(80), { orbit: "high" }));
    const stations = {
      ordered,
      climbing: stationAt(80, { targetRadius: 160 }),
      coasting: stationAt(80, { radialSpeed: 5 }),
    };
    for (const [name, station] of Object.entries(stations)) {
      assert.ok(!hear(station, null, 5.9).alarm, name);
      assert.ok(hear(station, null, 6.1).alarm, name);
    }
    // A new frame shows what the order did, so guessing is over.
    const confirmed = listen(WORLD, ordered, frameAt(80, { frameNumber: 2 }));
    assert.ok(hear(confirmed, null, 1.6).alarm);
    // Ordering the orbit it is in changes nothing.
    const same = markSent(queue(stationAt(80), { orbit: "middle" }));
    assert.ok(hear(same, null, 1.6).alarm);
  });

  it("predicts the signal from the last frame alone", () => {
    const hidden = hear(stationAt(HIDDEN_ANGLE), null, 0.5);
    const wait = predictSignalChange(WORLD, hidden);
    assert.ok(typeof wait === "number");
    const later = predictSignalChange(WORLD, hear(hidden, null, 0.5));
    assert.ok(typeof later === "number" && Math.abs(wait - later - 0.5) < 0.1, `${wait} s, then ${later} s`);
  });

  it("remembers what it sent, and nothing else about the satellite", () => {
    const sent = markSent(queue(queue(stationAt(80), { orbit: "low" }), { pointing: "travel" }));
    assert.deepEqual(sent.ordered, { orbit: "low", pointing: "travel" });
    assert.deepEqual(sent.pending, {});
    const secret = { orbit: "low", pointing: "sun", wheelLoad: 1 } as const;
    assert.deepEqual(initialGround(WORLD, frameAt(0), secret).ordered, { orbit: "low", pointing: "sun" });
  });
});
