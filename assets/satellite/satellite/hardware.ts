// The satellite's parts, and what happens to it when one of them breaks. This is
// the only place in the satellite that knows about faults.
import { type Motion, STEP, type World, wrap } from "../physics/index.ts";
import type { Telemetry } from "../protocol/index.ts";
import {
  type Craft,
  describe,
  goalAttitude,
  isBurning,
  manageWheels,
  navigate,
  pointingError,
  propel,
  steer,
} from "./flightSoftware.ts";

export const FAULT_NAMES = ["stuckJet", "stoppedWheel", "hungComputer", "deadRadio"] as const;
export type Fault = (typeof FAULT_NAMES)[number];

// Facing the planet or forward is a steady turn in the orbit plane, which takes
// no torque to keep up, so tracking adds nothing to the wheels. It only looks
// uneven because of the viewing angle. What loads them is a constant disturbance,
// sped up from the hours it would really take, and a main engine that pushes
// slightly off center.
const DISTURBANCE_LOAD_RATE = 0.012;
const BURN_LOAD_RATE = 0.04;
const STUCK_JET_LOAD_RATE = 0.12;
const SPIN_RATE = { stuckJet: 25, stoppedWheel: 4 };
const SPIN_UP_SECONDS = 1;

const loadWheels = (motion: Motion, rate: number): Motion => ({
  ...motion,
  wheelLoad: Math.min(1, motion.wheelLoad + rate * STEP),
});

// Turns freely, away from the sun, toward a rate.
const spin = (world: World, { motion, flight }: Craft, rate: number): Craft => {
  const attitudeRate = motion.attitudeRate + ((rate - motion.attitudeRate) * STEP) / SPIN_UP_SECONDS;
  return {
    motion: { ...motion, attitudeRate, attitude: wrap(motion.attitude + attitudeRate * STEP) },
    flight: { ...flight, previousGoal: goalAttitude(world, { motion, flight }, true), slewing: false, jets: 0 },
  };
};

// Turning and wheels together, because most faults break how they cooperate.
const control = (world: World, craft: Craft, fault: Fault | null): Craft => {
  const { motion, flight } = craft;
  switch (fault) {
    case "stuckJet": {
      // The stuck jet pushes counterclockwise. The wheels soak that up until they
      // are full, and then the satellite spins.
      const loaded = loadWheels(motion, STUCK_JET_LOAD_RATE);
      return loaded.wheelLoad < 1
        ? steer(world, { motion: loaded, flight }, true)
        : spin(world, { motion: loaded, flight }, -SPIN_RATE.stuckJet);
    }
    case "stoppedWheel":
      // Nothing holds the satellite on target, and the wheel load stops changing.
      return spin(world, craft, (motion.attitude < 0 ? -1 : 1) * SPIN_RATE.stoppedWheel);
    case "hungComputer":
      return { motion: { ...motion, attitudeRate: 0 }, flight: { ...flight, slewing: false, jets: 0 } };
    case "deadRadio":
    case null: {
      const safeMode = fault !== null;
      const steered = steer(world, craft, safeMode);
      const rate = DISTURBANCE_LOAD_RATE + (isBurning(steered.flight) ? BURN_LOAD_RATE : 0);
      return manageWheels({ ...steered, motion: loadWheels(steered.motion, rate) }, safeMode);
    }
  }
};

export const step = (world: World, craft: Craft, fault: Fault | null): Craft => {
  const controlled = control(world, navigate(world, craft, fault !== null), fault);
  return { ...controlled, motion: propel(world, controlled) };
};

export const sense = (world: World, craft: Craft, fault: Fault | null): Telemetry => {
  const { motion, flight } = craft;
  const { radius, radialSpeed, momentum, angle, wheelLoad } = motion;
  const safeMode = fault !== null;
  return {
    radius,
    radialSpeed,
    momentum,
    angle,
    wheelLoad,
    status: describe(flight, safeMode),
    jetsFiring: flight.jets !== 0 || fault === "stuckJet",
    pointingError: pointingError(world, craft, safeMode),
  };
};
