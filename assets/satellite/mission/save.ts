import type { Command, OrbitName, Pointing } from "../protocol/index.ts";
import { POINTINGS } from "../protocol/index.ts";
import type { Motion } from "../physics/index.ts";
import { type Flight, type Maneuver, ORBITS } from "../satellite/index.ts";
import { type Mission, initialState, initialTrouble } from "./state.ts";

// Raise this when a change to the state makes older saves mean something else.
const VERSION = 1;

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => Number.isFinite(value);
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isOrbit = (value: unknown): value is OrbitName => typeof value === "string" && Object.hasOwn(ORBITS, value);
const isPointing = (value: unknown): value is Pointing => POINTINGS.some((name) => name === value);

const parseMotion = (value: unknown): Motion | null => {
  if (!isFields(value)) return null;
  const { radius, radialSpeed, momentum, angle, attitude, attitudeRate, wheelLoad } = value;
  if (!isNumber(radius) || radius <= 90 || radius >= 200) return null;
  if (!isNumber(momentum) || momentum <= 0) return null;
  if (!isNumber(wheelLoad) || wheelLoad < 0 || wheelLoad > 1) return null;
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

const parseFlight = (value: unknown): Flight | null => {
  if (!isFields(value)) return null;
  const { targetRadius, orbit, pointing, slewing, jets, previousGoal, unload, unloading, unloadSeconds } = value;
  const maneuver = parseManeuver(value["maneuver"]);
  if (maneuver === null || !isOrbit(orbit) || !isPointing(pointing)) return null;
  if (!isNumber(targetRadius) || !Object.values(ORBITS).includes(targetRadius)) return null;
  if (jets !== -1 && jets !== 0 && jets !== 1) return null;
  if (!isNumber(previousGoal) || !isNumber(unloadSeconds)) return null;
  if (!isBoolean(slewing) || !isBoolean(unload) || !isBoolean(unloading)) return null;
  return { maneuver, targetRadius, orbit, pointing, slewing, jets, previousGoal, unload, unloading, unloadSeconds };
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

const parseMission = (saved: unknown): Mission | null => {
  if (!isFields(saved) || saved["version"] !== VERSION) return null;
  const { ground, trouble } = saved;
  if (!isFields(ground) || !isFields(trouble)) return null;
  const motion = parseMotion(saved["motion"]);
  const flight = parseFlight(saved["flight"]);
  const pending = parsePending(ground["pending"]);
  const recoveries = trouble["recoveries"];
  if (motion === null || flight === null || pending === null) return null;
  if (!isNumber(recoveries) || recoveries < 0) return null;
  return { motion, flight, ground: { pending }, trouble: { ...initialTrouble(), recoveries } };
};

export const save = (state: Mission): string => JSON.stringify({ version: VERSION, ...state });

// Reads a saved state. Anything malformed gives the initial state instead, so a
// bad value in storage cannot strand the satellite. An unfinished orbit change is
// saved like the rest and carries on. A fault does not: somebody coming back finds
// a working satellite.
export const restore = (text: string | null): Mission => {
  if (text === null) return initialState();
  let saved: unknown;
  try {
    saved = JSON.parse(text);
  } catch {
    return initialState();
  }
  return parseMission(saved) ?? initialState();
};
