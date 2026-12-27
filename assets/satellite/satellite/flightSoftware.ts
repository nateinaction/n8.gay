// The flight computer: modes, pointing and burns. It must never learn which fault
// has been injected, only whether it is in safe mode.
import {
  type Motion,
  STEP,
  type World,
  degrees,
  energy,
  orbitShape,
  project,
  stepCircular,
  stepFree,
  velocityInView,
  wrap,
} from "../physics/index.ts";
import type { OrbitName, Pointing, Status } from "../protocol/index.ts";

export const ORBITS: Readonly<Record<OrbitName, number>> = { low: 104, middle: 136, high: 160 };

const ENGINE_ACCELERATION = 1.6;
const JET_ACCELERATION = 150;
const MAX_SLEW_RATE = 100;
// Above this error the cold gas jets turn the satellite. Below it, reaction
// wheels hold it on target without firing anything.
const SLEW_THRESHOLD = 12;

const FULL_LOAD = 0.8;
// Enough room for the longest orbit change, which cannot stop to unload.
const MAX_LOAD_BEFORE_BURN = 0.45;
const EMPTY_LOAD = 0.1;
const UNLOAD_RATE = 0.35;
const PULSE = { period: 0.6, on: 0.25 };

export type Direction = -1 | 1;
export type Jets = -1 | 0 | 1;

// An orbit change is two burns: one to reach the new height on the far side, and
// one there to stay at it. `direction` is 1 to climb and -1 to descend.
export type TransferPhase = "align" | "firstBurn" | "coast" | "secondBurn";
export type Maneuver =
  | { readonly phase: "circular" }
  | { readonly phase: TransferPhase; readonly direction: Direction };

export type Flight = {
  readonly maneuver: Maneuver;
  readonly targetRadius: number;
  readonly orbit: OrbitName;
  readonly pointing: Pointing;
  readonly slewing: boolean;
  readonly jets: Jets;
  readonly previousGoal: number;
  readonly unload: boolean;
  readonly unloading: boolean;
  readonly unloadSeconds: number;
};

export type Craft = { readonly motion: Motion; readonly flight: Flight };

export const initialFlight = (): Flight => ({
  maneuver: { phase: "circular" },
  targetRadius: ORBITS.middle,
  orbit: "middle",
  pointing: "sun",
  slewing: false,
  jets: 0,
  previousGoal: 0,
  unload: false,
  unloading: false,
  unloadSeconds: 0,
});

const signOf = (value: number): Jets => {
  if (value > 0) return 1;
  return value < 0 ? -1 : 0;
};

export const isBurning = ({ maneuver }: Flight): boolean =>
  maneuver.phase === "firstBurn" || maneuver.phase === "secondBurn";

// The attitude that aims the dish along a direction. The logo is drawn with the
// dish at the upper left, which is also where the planet's light comes from, so
// attitude 0 points at the sun.
const aim = (x: number, y: number): number => degrees(Math.atan2(y, x)) + 135;

export const goalAttitude = (world: World, { motion, flight }: Craft, safeMode: boolean): number => {
  const forward = () => {
    const { x, y } = velocityInView(world.observer, motion);
    return aim(x, y);
  };
  if (flight.maneuver.phase !== "circular") {
    // The engine is opposite the dish, so facing forward speeds the satellite up.
    return forward() + (flight.maneuver.direction > 0 ? 0 : 180);
  }
  // Safe mode faces the sun, to keep the batteries charged.
  if (flight.pointing === "sun" || safeMode) return 0;
  if (flight.pointing === "travel") return forward();
  const { x, y } = project(world.observer, motion.radius, motion.angle);
  return aim(-x, -y);
};

export const pointingError = (world: World, craft: Craft, safeMode: boolean): number =>
  Math.abs(wrap(goalAttitude(world, craft, safeMode) - craft.motion.attitude));

export const steer = (world: World, craft: Craft, safeMode: boolean): Craft => {
  const { motion, flight } = craft;
  const goal = goalAttitude(world, craft, safeMode);
  const error = wrap(goal - motion.attitude);
  const goalRate = wrap(goal - flight.previousGoal) / STEP;
  // A new command moves the goal at once, which is not a rate to match.
  const trackRate = Math.abs(goalRate) > 2 * MAX_SLEW_RATE ? 0 : goalRate;

  if (!flight.slewing && Math.abs(error) < SLEW_THRESHOLD) {
    const move = trackRate * STEP + error * Math.min(1, 8 * STEP);
    return {
      motion: { ...motion, attitude: wrap(motion.attitude + move), attitudeRate: trackRate },
      flight: { ...flight, previousGoal: goal, jets: 0 },
    };
  }

  // Turn as fast as still allows stopping on the goal, coasting in between.
  const stoppable = Math.sqrt(1.2 * JET_ACCELERATION * Math.abs(error));
  const wanted = trackRate + Math.sign(error) * Math.min(MAX_SLEW_RATE, stoppable);
  const rateError = wanted - motion.attitudeRate;
  const fires = Math.abs(rateError) > (flight.jets === signOf(rateError) ? 2 : 12);
  const jets = fires ? signOf(rateError) : 0;
  const attitudeRate = motion.attitudeRate + jets * JET_ACCELERATION * STEP;
  const settled = Math.abs(error) < 2 && Math.abs(attitudeRate - trackRate) < 25;
  return {
    motion: { ...motion, attitude: wrap(motion.attitude + attitudeRate * STEP), attitudeRate },
    flight: { ...flight, previousGoal: goal, jets: settled ? 0 : jets, slewing: !settled },
  };
};

const startTransfer = (motion: Motion, flight: Flight, safeMode: boolean): Flight => {
  if (safeMode) return flight;
  const targetRadius = ORBITS[flight.orbit];
  if (targetRadius === flight.targetRadius || flight.unloading) return flight;
  if (motion.wheelLoad > MAX_LOAD_BEFORE_BURN) return { ...flight, unload: true };
  return { ...flight, targetRadius, maneuver: { phase: "align", direction: targetRadius > motion.radius ? 1 : -1 } };
};

const isPhaseDone = (world: World, craft: Craft, phase: TransferPhase, direction: Direction, safeMode: boolean) => {
  const { motion, flight } = craft;
  const { planet } = world;
  switch (phase) {
    case "align":
      return !flight.slewing && pointingError(world, craft, safeMode) < 3;
    case "firstBurn": {
      const { size, eccentricity } = orbitShape(planet, motion);
      return direction * (size / (1 - direction * eccentricity) - flight.targetRadius) >= 0;
    }
    case "coast":
      return direction * motion.radialSpeed <= 0;
    case "secondBurn":
      return direction * (energy(planet, motion) + planet.gravity / (2 * flight.targetRadius)) >= 0;
  }
};

const NEXT_PHASE = {
  align: "firstBurn",
  firstBurn: "coast",
  coast: "secondBurn",
  secondBurn: "circular",
} as const satisfies Record<TransferPhase, Maneuver["phase"]>;

export const navigate = (world: World, craft: Craft, safeMode: boolean): Craft => {
  const { motion, flight } = craft;
  const { maneuver } = flight;
  if (maneuver.phase === "circular") return { motion, flight: startTransfer(motion, flight, safeMode) };
  if (!isPhaseDone(world, craft, maneuver.phase, maneuver.direction, safeMode)) return craft;
  const phase = NEXT_PHASE[maneuver.phase];
  const next: Maneuver = phase === "circular" ? { phase } : { phase, direction: maneuver.direction };
  return { motion, flight: { ...flight, maneuver: next } };
};

export const propel = ({ planet }: World, { motion, flight }: Craft): Motion => {
  const { maneuver } = flight;
  if (maneuver.phase === "circular") return stepCircular(planet, motion, flight.targetRadius);
  if (maneuver.phase === "align") {
    // Hold the height until the engine points the right way.
    return stepCircular(planet, motion, motion.radius);
  }
  return stepFree(planet, motion, isBurning(flight) ? maneuver.direction * ENGINE_ACCELERATION : 0);
};

export const canUnload = ({ wheelLoad }: Motion): boolean => wheelLoad > 2 * EMPTY_LOAD;

// The jets take the load off in pulses, against the wheels as they spin down, so
// the satellite stays on target. Slews and orbit changes go first.
export const manageWheels = (craft: Craft, safeMode: boolean): Craft => {
  const { motion, flight } = craft;
  if (flight.slewing || flight.maneuver.phase !== "circular" || safeMode) return craft;
  if (!flight.unloading) {
    const wanted = flight.unload || motion.wheelLoad >= FULL_LOAD;
    return { motion, flight: { ...flight, unload: false, unloading: wanted && canUnload(motion), unloadSeconds: 0 } };
  }
  const firing = flight.unloadSeconds % PULSE.period < PULSE.on;
  const wheelLoad = motion.wheelLoad - (firing ? UNLOAD_RATE * STEP : 0);
  return {
    motion: { ...motion, wheelLoad },
    flight: {
      ...flight,
      jets: firing ? -1 : 0,
      unloadSeconds: flight.unloadSeconds + STEP,
      unloading: wheelLoad > EMPTY_LOAD,
    },
  };
};

// Nothing left to do, and nothing asked for.
export const isIdle = (world: World, craft: Craft): boolean => {
  const { motion, flight } = craft;
  return (
    flight.maneuver.phase === "circular" &&
    !flight.slewing &&
    !flight.unloading &&
    !flight.unload &&
    ORBITS[flight.orbit] === flight.targetRadius &&
    Math.abs(motion.radius - flight.targetRadius) < 0.1 &&
    pointingError(world, craft, false) < SLEW_THRESHOLD
  );
};

export const describe = (flight: Flight, safeMode: boolean): Status => {
  if (safeMode) return "safeMode";
  if (isBurning(flight)) return "mainBurn";
  if (flight.slewing) return "slewing";
  if (flight.unloading) return "unloading";
  return flight.maneuver.phase === "circular" ? "nominal" : "coasting";
};
