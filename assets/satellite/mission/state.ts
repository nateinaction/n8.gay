import { type Ground, initialGround } from "../ground/index.ts";
import { type Motion, type World, circularMomentum } from "../physics/index.ts";
import type { Fix, Telemetry } from "../protocol/index.ts";
import { type Fault, type Flight, ORBITS, initialFlight } from "../satellite/index.ts";
import { type Schedule, initialSchedule } from "./schedule.ts";

export const WORLD: World = {
  // Gravity, chosen so that the middle orbit takes 24 seconds.
  planet: { radius: 66, gravity: (4 * Math.PI ** 2 * ORBITS.middle ** 3) / 24 ** 2 },
  observer: { tilt: 40 / 136, roll: -18 },
};
export const START_ANGLE = 45;

export type Trouble = {
  readonly fault: Fault | null;
  readonly faultSeconds: number;
  // The last frame before the flight computer hung, which it goes on repeating.
  readonly heldFrame: Telemetry | null;
  readonly fix: Fix | null;
  readonly fixSeconds: number;
  readonly fixResult: "none" | "worked" | "failed";
  readonly recoveries: number;
};

export type Mission = {
  readonly motion: Motion;
  readonly flight: Flight;
  readonly ground: Ground;
  readonly trouble: Trouble;
  readonly schedule: Schedule;
};

export const initialTrouble = (): Trouble => ({
  fault: null,
  faultSeconds: 0,
  heldFrame: null,
  fix: null,
  fixSeconds: 0,
  fixResult: "none",
  recoveries: 0,
});

// The seed decides when faults come and which, for the whole mission.
export const initialState = (seed: number): Mission => ({
  motion: {
    radius: ORBITS.middle,
    radialSpeed: 0,
    momentum: circularMomentum(WORLD.planet, ORBITS.middle),
    angle: START_ANGLE,
    attitude: 0,
    attitudeRate: 0,
    wheelLoad: 0.3,
  },
  flight: initialFlight(),
  ground: initialGround(),
  trouble: initialTrouble(),
  schedule: initialSchedule(seed),
});
