// The satellite's parts: what the sensors read, what the actuators do, and what
// happens when a part breaks. This is the only place in the satellite that knows
// about faults, or about what is really happening.
import { type Motion, STEP, type World, stepCircular, stepFree, wrap } from "../physics/index.ts";
import type { Telemetry } from "../protocol/index.ts";
import {
  type Actuators,
  BURN_LOAD_RATE,
  DISTURBANCE_LOAD_RATE,
  type Flight,
  JET_ACCELERATION,
  type Sensors,
  UNLOAD_RATE,
  driftWithFullWheels,
  fly,
  isIdle as isFlightIdle,
  report,
  spinUp,
} from "./flightSoftware.ts";

export const FAULT_NAMES = ["stuckJet", "stoppedWheel", "hungComputer", "deadRadio"] as const;
export type Fault = (typeof FAULT_NAMES)[number];

export type Craft = {
  readonly motion: Motion;
  readonly flight: Flight;
  // The last frame the computer wrote. The radio sends it over and over.
  readonly frame: Telemetry;
};
type Parts = Pick<Craft, "motion" | "flight">;

const STUCK_JET_LOAD_RATE = 0.12;
const SPIN_RATE = { stuckJet: 25, stoppedWheel: 4 };

const readSensors = ({ motion, flight }: Parts, fault: Fault | null): Sensors => ({
  ...motion,
  jetsFiring: flight.jets !== 0 || fault === "stuckJet",
  transmitterFailed: fault === "deadRadio",
});

// What the computer would report now, if it is running.
export const sense = (world: World, craft: Parts, fault: Fault | null, frameNumber: number): Telemetry =>
  report(world, craft.flight, readSensors(craft, fault), frameNumber);

// What the radio sends, or null if it is dead. Its receiver is a separate part, so
// commands still get through.
export const transmit = ({ frame }: Craft, fault: Fault | null): Telemetry | null =>
  fault === "deadRadio" ? null : frame;

export const isIdle = (world: World, craft: Parts): boolean =>
  isFlightIdle(world, craft.flight, readSensors(craft, null));

// The wheels soak up every push that would turn the satellite, until they are full.
const loadWheels = (motion: Motion, rate: number, fault: Fault | null): Motion =>
  fault === "stoppedWheel" ? motion : { ...motion, wheelLoad: Math.min(1, motion.wheelLoad + rate * STEP) };

// What the surroundings and a leaking jet do to the wheels, whatever the computer
// orders.
const disturb = (motion: Motion, fault: Fault | null): Motion =>
  loadWheels(motion, fault === "stuckJet" ? STUCK_JET_LOAD_RATE : DISTURBANCE_LOAD_RATE, fault);

// What the engine and the unloading jets do to them.
const strain = (motion: Motion, { unload, orbit }: Actuators, fault: Fault | null): Motion => {
  const isThrusting = "thrust" in orbit && orbit.thrust !== 0;
  return loadWheels(motion, (isThrusting ? BURN_LOAD_RATE : 0) - (unload ? UNLOAD_RATE : 0), fault);
};

// How fast the satellite turns next when the wheels cannot hold it, or null when
// they can.
const drift = ({ attitude, attitudeRate, wheelLoad }: Motion, fault: Fault | null): number | null => {
  // Away from the sun.
  if (fault === "stoppedWheel") return spinUp(attitudeRate, (attitude < 0 ? -1 : 1) * SPIN_RATE.stoppedWheel);
  if (wheelLoad < 1) return null;
  // The stuck jet pushes counterclockwise, like the disturbance but harder.
  return fault === "stuckJet" ? spinUp(attitudeRate, -SPIN_RATE.stuckJet) : driftWithFullWheels(attitudeRate);
};

const turnFreely = (motion: Motion, attitudeRate: number): Motion => ({
  ...motion,
  attitudeRate,
  attitude: wrap(motion.attitude + attitudeRate * STEP),
});

const turn = (motion: Motion, { turn: order }: Actuators, fault: Fault | null): Motion => {
  if (order.by === "jets") return turnFreely(motion, motion.attitudeRate + order.jets * JET_ACCELERATION * STEP);
  const driftingRate = drift(motion, fault);
  if (driftingRate !== null) return turnFreely(motion, driftingRate);
  return { ...motion, attitude: wrap(motion.attitude + order.degrees), attitudeRate: order.rate };
};

const propel = ({ planet }: World, motion: Motion, { orbit }: Actuators): Motion =>
  "holdRadius" in orbit ? stepCircular(planet, motion, orbit.holdRadius) : stepFree(planet, motion, orbit.thrust);

// With no new orders, the wheels hold still and the orbit stays as it is.
const holdStill = ({ radius }: Motion): Actuators => ({
  turn: { by: "wheels", degrees: 0, rate: 0 },
  unload: false,
  orbit: { holdRadius: radius },
});

export const step = (world: World, craft: Craft, fault: Fault | null): Craft => {
  const { flight: before, frame } = craft;
  const disturbed = disturb(craft.motion, fault);
  const isHung = fault === "hungComputer";
  const { flight, actuators } = isHung
    ? { flight: before, actuators: holdStill(disturbed) }
    : fly(world, before, readSensors({ motion: disturbed, flight: before }, fault));
  const motion = propel(world, turn(strain(disturbed, actuators, fault), actuators, fault), actuators);
  return { motion, flight, frame: isHung ? frame : sense(world, { motion, flight }, fault, frame.frameNumber + 1) };
};
