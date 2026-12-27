// The two ways to look at a mission. Comparing them is how visitors find a fault.
import { secondsToSignalChange } from "../ground/index.ts";
import { type Point, type Position, orbitPath, project } from "../physics/index.ts";
import type { Fix, OrbitName, Pointing, Telemetry } from "../protocol/index.ts";
import { type Jets, isBurning, sense } from "../satellite/index.ts";
import { hasSignal } from "./flight.ts";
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

// What the ground station shows.
export type ConsoleView = {
  readonly telemetry: Telemetry;
  readonly orbitNumber: number;
  // Above the surface, in planet radii.
  readonly altitude: number;
  readonly locked: boolean;
  // Seconds until the signal is lost or comes back.
  readonly signalChange: number | "never" | "unknown";
};

export const consoleView = (state: Mission): ConsoleView => {
  const { heldFrame, fault } = state.trouble;
  const telemetry = heldFrame ?? sense(WORLD, state, fault);
  const dead = fault === "deadRadio";
  return {
    telemetry,
    orbitNumber: Math.floor((telemetry.angle - START_ANGLE) / 360) + 1,
    altitude: (telemetry.radius - WORLD.planet.radius) / WORLD.planet.radius,
    locked: heldFrame !== null || (hasSignal(state) && !dead),
    signalChange: dead ? "unknown" : (secondsToSignalChange(WORLD, telemetry) ?? "never"),
  };
};

export type Requested = { readonly orbit: OrbitName; readonly pointing: Pointing; readonly fix: Fix | null };

// What the visitor last asked for, whether or not it has reached the satellite.
export const requested = ({ flight, trouble, ground }: Mission): Requested => ({
  orbit: ground.pending.orbit ?? flight.orbit,
  pointing: ground.pending.pointing ?? flight.pointing,
  fix: ground.pending.fix ?? trouble.fix,
});
