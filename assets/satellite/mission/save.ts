import { initialGround } from "../ground/index.ts";
import type { Motion } from "../physics/index.ts";
import type { Command, OrbitName, Pointing } from "../protocol/index.ts";
import { POINTINGS } from "../protocol/index.ts";
import { type Flight, type Maneuver, ORBITS, initialHealth } from "../satellite/index.ts";
import { initialSchedule } from "./schedule.ts";
import { type Mission, WORLD, initialState, initialTrouble, switchOn } from "./state.ts";

// Raise this when a change to the state makes older saves mean something else.
const VERSION = 1;

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => Number.isFinite(value);
const isBetween = (value: unknown, min: number, max: number): value is number =>
  isNumber(value) && value >= min && value <= max;
const isStrictlyBetween = (value: unknown, min: number, max: number): value is number =>
  isNumber(value) && value > min && value < max;
const isPositive = (value: unknown): value is number => isNumber(value) && value > 0;
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isJets = (value: unknown): value is -1 | 0 | 1 => value === -1 || value === 0 || value === 1;
const isOrbit = (value: unknown): value is OrbitName => typeof value === "string" && Object.hasOwn(ORBITS, value);
const isTargetRadius = (value: unknown): value is number => isNumber(value) && Object.values(ORBITS).includes(value);
const isPointing = (value: unknown): value is Pointing => POINTINGS.some((name) => name === value);

const parseMotion = (value: unknown): Motion | null => {
  if (!isFields(value)) return null;
  const { radius, radialSpeed, momentum, angle, attitude, attitudeRate, wheelLoad } = value;
  if (!isStrictlyBetween(radius, 90, 200) || !isPositive(momentum) || !isBetween(wheelLoad, 0, 1)) return null;
  if (!isNumber(radialSpeed) || !isNumber(angle) || !isNumber(attitude) || !isNumber(attitudeRate)) return null;
  return { radius, radialSpeed, momentum, angle, attitude, attitudeRate, wheelLoad };
};

const parseManeuver = (value: unknown): Maneuver | null => {
  if (!isFields(value)) return null;
  const { phase, direction } = value;
  switch (phase) {
    case "circular":
      return { phase };
    case "align":
    case "firstBurn":
    case "coast":
    case "secondBurn":
      return direction === 1 || direction === -1 ? { phase, direction } : null;
    default:
      return null;
  }
};

// Safe mode does not come back, because the fault behind it does not either.
const parseFlight = (value: unknown, motion: Motion): Flight | null => {
  if (!isFields(value)) return null;
  const { targetRadius, orbit, pointing, slewing, jets, previousGoal, unload, unloading, unloadSeconds } = value;
  const maneuver = parseManeuver(value["maneuver"]);
  if (maneuver === null || !isOrbit(orbit) || !isPointing(pointing)) return null;
  if (!isTargetRadius(targetRadius) || !isJets(jets)) return null;
  if (!isNumber(previousGoal) || !isNumber(unloadSeconds)) return null;
  if (!isBoolean(slewing) || !isBoolean(unload) || !isBoolean(unloading)) return null;
  const health = initialHealth(motion);
  return {
    maneuver,
    targetRadius,
    orbit,
    pointing,
    slewing,
    jets,
    previousGoal,
    unload,
    unloading,
    unloadSeconds,
    health,
  };
};

// Leaves out a waiting fix, because the fault it was for does not come back.
const parsePending = (value: unknown): Command | null => {
  if (!isFields(value)) return null;
  const { orbit, pointing, unload } = value;
  if (orbit !== undefined && !isOrbit(orbit)) return null;
  if (pointing !== undefined && !isPointing(pointing)) return null;
  if (unload !== undefined && unload !== true) return null;
  return {
    ...(orbit === undefined ? {} : { orbit }),
    ...(pointing === undefined ? {} : { pointing }),
    ...(unload === undefined ? {} : { unload }),
  };
};

const parseMission = (saved: unknown, seed: number): Mission | null => {
  if (!isFields(saved) || saved["version"] !== VERSION) return null;
  const { ground, trouble } = saved;
  if (!isFields(ground) || !isFields(trouble)) return null;
  const motion = parseMotion(saved["motion"]);
  if (motion === null) return null;
  const flight = parseFlight(saved["flight"], motion);
  const pending = parsePending(ground["pending"]);
  const recoveries = trouble["recoveries"];
  if (flight === null || pending === null) return null;
  if (!isNumber(recoveries) || recoveries < 0) return null;
  const craft = switchOn({ motion, flight });
  return {
    ...craft,
    ground: initialGround(WORLD, craft.frame, flight, pending),
    trouble: { ...initialTrouble(), recoveries },
    schedule: initialSchedule(seed),
  };
};

// Leaves out the schedule: a new visit starts calm, from a seed of its own. The
// ground station keeps only its waiting commands, and starts from a new frame.
export const save = ({ motion, flight, ground, trouble }: Mission): string =>
  JSON.stringify({ version: VERSION, motion, flight, ground: { pending: ground.pending }, trouble });

// Reads a saved state. Anything malformed gives the initial state instead, so a
// bad value in storage cannot strand the satellite. An unfinished orbit change is
// saved like the rest and carries on. A fault does not: somebody coming back finds
// a working satellite.
export const restore = (text: string | null, seed: number): Mission => {
  if (text === null) return initialState(seed);
  let saved: unknown;
  try {
    saved = JSON.parse(text);
  } catch {
    return initialState(seed);
  }
  return parseMission(saved, seed) ?? initialState(seed);
};
