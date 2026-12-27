// The two ways to look at a mission. Comparing them is how visitors find a fault.
import { predictSignalChange } from "../ground/index.ts";
import { type Point, type Position, orbitPath, project } from "../physics/index.ts";
import type { Fix, OrbitName, Pointing, Telemetry } from "../protocol/index.ts";
import { type Jets, isBurning } from "../satellite/index.ts";
import { type Mission, START_ANGLE, WORLD } from "./state.ts";

// What is really happening.
export type SceneView = {
  readonly position: Position;
  readonly attitude: number;
  readonly engineOn: boolean;
  readonly jets: Jets | "stuck";
  readonly ring: readonly Point[];
};

export const sceneView = ({ motion, flight, trouble }: Mission): SceneView => ({
  position: project(WORLD.observer, motion.radius, motion.angle),
  attitude: motion.attitude,
  engineOn: isBurning(flight),
  jets: trouble.fault === "stuckJet" ? "stuck" : flight.jets,
  ring: orbitPath(WORLD, motion),
});

// What the ground station shows, all of it from what it has received.
export type ConsoleView = {
  // The last frame, however old it is.
  readonly telemetry: Telemetry;
  readonly orbitNumber: number;
  // Above the surface, in planet radii.
  readonly altitude: number;
  readonly locked: boolean;
  // Seconds until the signal is lost or comes back.
  readonly signalChange: number | "never" | "unknown";
};

export const consoleView = ({ ground }: Mission): ConsoleView => {
  const { frame: telemetry, locked } = ground;
  return {
    telemetry,
    orbitNumber: Math.floor((telemetry.angle - START_ANGLE) / 360) + 1,
    altitude: (telemetry.radius - WORLD.planet.radius) / WORLD.planet.radius,
    locked,
    signalChange: predictSignalChange(WORLD, ground),
  };
};

export type Requested = { readonly orbit: OrbitName; readonly pointing: Pointing; readonly fix: Fix | null };

// What the visitor last asked for, whether or not it has reached the satellite.
export const requested = ({ trouble, ground: { pending, ordered } }: Mission): Requested => ({
  orbit: pending.orbit ?? ordered.orbit,
  pointing: pending.pointing ?? ordered.pointing,
  fix: pending.fix ?? trouble.fix,
});
