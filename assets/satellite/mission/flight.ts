import { initialGround, isWaiting as isGroundWaiting, queue } from "../ground/index.ts";
import { STEP, isHidden } from "../physics/index.ts";
import type { Command, Fix } from "../protocol/index.ts";
import { type Fault, canUnload as canUnloadWheels, isIdle, sense, step as stepSatellite } from "../satellite/index.ts";
import { type Mission, type Trouble, WORLD } from "./state.ts";

// What can break. Each fault has one fix, and leaves its own trace in the
// telemetry: that trace is the puzzle, so keep them distinct.
export const FAULTS: Readonly<Record<Fault, { readonly fix: Fix; readonly cause: string; readonly hint: string }>> = {
  stuckJet: { fix: "closeValves", cause: "a jet valve was stuck open", hint: "compare the jets with the wheel load" },
  stoppedWheel: { fix: "restartWheels", cause: "a reaction wheel had stopped", hint: "watch the pointing error" },
  hungComputer: {
    fix: "reboot",
    cause: "the flight computer had hung",
    hint: "check that every reading still changes",
  },
  // No signal, even in plain view. Only the transmitter is dead: commands still
  // get through.
  deadRadio: {
    fix: "switchRadio",
    cause: "the main radio had died",
    hint: "compare the signal with where the satellite is",
  },
};
const FIX_SECONDS = 2;

export const isFaulted = ({ trouble }: Mission): boolean => trouble.fault !== null;
export const hasSignal = ({ motion }: Mission): boolean => !isHidden(WORLD, motion.radius, motion.angle);
export const isWaiting = ({ ground }: Mission): boolean => isGroundWaiting(ground);
export const canUnload = ({ motion }: Mission): boolean => canUnloadWheels(motion);

// Nothing more will happen without a command. A fault waits for its fix.
export const isSettled = (state: Mission): boolean => {
  if (isWaiting(state)) return false;
  return isFaulted(state) ? state.trouble.fix === null : isIdle(WORLD, state);
};

const receive = (state: Mission, { fix, ...orders }: Command): Mission => ({
  ...state,
  flight: { ...state.flight, ...orders },
  trouble: fix === undefined ? state.trouble : { ...state.trouble, fix, fixResult: "none" },
});

// Commands sent with no signal wait on the ground until it is back.
export const command = (state: Mission, order: Command): Mission =>
  hasSignal(state) ? receive(state, order) : { ...state, ground: queue(state.ground, order) };

const deliver = (state: Mission): Mission =>
  isWaiting(state) && hasSignal(state) ? { ...receive(state, state.ground.pending), ground: initialGround() } : state;

// Starts only from quiet flight in view, so that every symptom comes from the
// fault itself. Returns the state unchanged when it cannot start yet.
export const startFault = (state: Mission, fault: Fault): Mission => {
  if (isFaulted(state) || !isSettled(state) || !hasSignal(state)) return state;
  const heldFrame = fault === "hungComputer" ? sense(WORLD, state, null) : null;
  return {
    ...state,
    trouble: { ...state.trouble, fault, faultSeconds: 0, heldFrame, fix: null, fixResult: "none" },
  };
};

const stepTrouble = (trouble: Trouble): Trouble => {
  if (trouble.fault === null) return trouble;
  const timed = { ...trouble, faultSeconds: trouble.faultSeconds + STEP };
  if (trouble.fix === null) return timed;
  if (trouble.fixSeconds < FIX_SECONDS) return { ...timed, fixSeconds: trouble.fixSeconds + STEP };
  const tried = { ...timed, fix: null, fixSeconds: 0 };
  return FAULTS[trouble.fault].fix === trouble.fix
    ? { ...tried, fault: null, heldFrame: null, fixResult: "worked", recoveries: trouble.recoveries + 1 }
    : { ...tried, fixResult: "failed" };
};

export const step = (state: Mission): Mission => {
  const delivered = deliver(state);
  const trouble = stepTrouble(delivered.trouble);
  const { motion, flight } = stepSatellite(WORLD, delivered, trouble.fault);
  return { motion, flight, ground: delivered.ground, trouble };
};
