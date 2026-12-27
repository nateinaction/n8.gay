import { type Ground, initialGround } from "../ground/index.ts";
import { type Motion, type World, circularMomentum } from "../physics/index.ts";
import type { Fix } from "../protocol/index.ts";
import { type Craft, type Fault, ORBITS, initialFlight, sense } from "../satellite/index.ts";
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
  readonly fix: Fix | null;
  readonly fixSeconds: number;
  readonly fixResult: "none" | "worked" | "failed";
  readonly recoveries: number;
};

export type Mission = Craft & {
  readonly ground: Ground;
  readonly trouble: Trouble;
  readonly schedule: Schedule;
};

export const initialTrouble = (): Trouble => ({
  fault: null,
  faultSeconds: 0,
  fix: null,
  fixSeconds: 0,
  fixResult: "none",
  recoveries: 0,
});

// Adds the first frame, for before the computer has written one.
export const switchOn = (craft: Pick<Craft, "motion" | "flight">): Craft => ({
  ...craft,
  frame: sense(WORLD, craft, null, 0),
});

const START_MOTION: Motion = {
  radius: ORBITS.middle,
  radialSpeed: 0,
  momentum: circularMomentum(WORLD.planet, ORBITS.middle),
  angle: START_ANGLE,
  attitude: 0,
  attitudeRate: 0,
  wheelLoad: 0.3,
};

// The seed decides when faults come and which, for the whole mission.
export const initialState = (seed: number): Mission => {
  const craft = switchOn({ motion: START_MOTION, flight: initialFlight(START_MOTION) });
  return {
    ...craft,
    ground: initialGround(WORLD, craft.frame, craft.flight),
    trouble: initialTrouble(),
    schedule: initialSchedule(seed),
  };
};
