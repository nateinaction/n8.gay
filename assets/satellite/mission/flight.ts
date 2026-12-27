import { isWaiting as isGroundWaiting, listen, markSent, queue } from "../ground/index.ts";
import { STEP, isHidden } from "../physics/index.ts";
import type { Command, Fix } from "../protocol/index.ts";
import {
  type Fault,
  canUnload as canUnloadWheels,
  isIdle,
  step as stepSatellite,
  transmit,
} from "../satellite/index.ts";
import { countDown, isDue, pickFault, startCalm } from "./schedule.ts";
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

// What is really broken, which only the puzzle knows. The ground station has
// hasAlarm() to go by.
export const isFaulted = ({ trouble }: Mission): boolean => trouble.fault !== null;
export const hasSignal = ({ motion }: Mission): boolean => !isHidden(WORLD, motion.radius, motion.angle);
export const isWaiting = ({ ground }: Mission): boolean => isGroundWaiting(ground);
export const hasAlarm = ({ ground }: Mission): boolean => ground.alarm;
// Going by the last reading.
export const canUnload = ({ ground }: Mission): boolean => canUnloadWheels(ground.frame);

// Nothing more will happen without a command. A fault waits for its fix.
export const isSettled = (state: Mission): boolean => {
  if (isWaiting(state)) return false;
  return isFaulted(state) ? state.trouble.fix === null : isIdle(WORLD, state);
};

// Settled, and the ground station knows it: it is receiving a healthy satellite, or
// it has noticed the fault.
export const isSettledOnConsole = (state: Mission): boolean =>
  isSettled(state) && (isFaulted(state) ? hasAlarm(state) : state.ground.locked && !hasAlarm(state));

// A fix does nothing when nothing is broken.
const receive = (state: Mission, { fix, ...orders }: Command): Mission => ({
  ...state,
  flight: { ...state.flight, ...orders },
  trouble: fix === undefined || !isFaulted(state) ? state.trouble : { ...state.trouble, fix, fixResult: "none" },
});

// The first flight command starts the wait for a fault.
const engage = (state: Mission, { orbit, pointing, unload }: Command): Mission => {
  const isFlightOrder = orbit !== undefined || pointing !== undefined || unload !== undefined;
  if (!isFlightOrder || isFaulted(state) || state.schedule.calmSteps !== null) return state;
  return { ...state, schedule: startCalm(state.schedule) };
};

const deliver = (state: Mission): Mission =>
  isWaiting(state) && hasSignal(state)
    ? { ...receive(state, state.ground.pending), ground: markSent(state.ground) }
    : state;

// Commands sent with no signal wait on the ground until it is back.
export const command = (state: Mission, order: Command): Mission => {
  const engaged = engage(state, order);
  return deliver({ ...engaged, ground: queue(engaged.ground, order) });
};

// Whether somebody has the controls open. Faults only come while they do.
export const watch = (state: Mission, watched: boolean): Mission =>
  state.schedule.watched === watched ? state : { ...state, schedule: { ...state.schedule, watched } };

const canStartFault = (state: Mission): boolean =>
  !isFaulted(state) && isSettled(state) && hasSignal(state) && !hasAlarm(state);

// Starts only from quiet flight in view, so that every symptom comes from the
// fault itself. Returns the state unchanged when it cannot start yet.
export const startFault = (state: Mission, fault: Fault): Mission => {
  if (!canStartFault(state)) return state;
  return {
    ...state,
    trouble: { ...state.trouble, fault, faultSeconds: 0, fix: null, fixResult: "none" },
    schedule: { ...state.schedule, calmSteps: null, lastFault: fault },
  };
};

// Ends the calm. The fault still waits until it can start.
export const requestFault = (state: Mission): Mission =>
  isFaulted(state) ? state : { ...state, schedule: { ...state.schedule, calmSteps: 0 } };

const startDueFault = (state: Mission): Mission => {
  if (!isDue(state.schedule) || !canStartFault(state)) return state;
  const { fault, schedule } = pickFault(state.schedule);
  return startFault({ ...state, schedule }, fault);
};

const stepTrouble = (trouble: Trouble): Trouble => {
  if (trouble.fault === null) return trouble;
  const timed = { ...trouble, faultSeconds: trouble.faultSeconds + STEP };
  if (trouble.fix === null) return timed;
  if (trouble.fixSeconds < FIX_SECONDS) return { ...timed, fixSeconds: trouble.fixSeconds + STEP };
  const tried = { ...timed, fix: null, fixSeconds: 0 };
  return FAULTS[trouble.fault].fix === trouble.fix
    ? { ...tried, fault: null, fixResult: "worked", recoveries: trouble.recoveries + 1 }
    : { ...tried, fixResult: "failed" };
};

export const step = (state: Mission): Mission => {
  const delivered = deliver(state);
  const trouble = stepTrouble(delivered.trouble);
  const craft = stepSatellite(WORLD, delivered, trouble.fault);
  const isRepaired = isFaulted(delivered) && trouble.fault === null;
  const schedule = isRepaired ? startCalm(delivered.schedule) : countDown(delivered.schedule);
  const isInView = !isHidden(WORLD, craft.motion.radius, craft.motion.angle);
  const ground = listen(WORLD, delivered.ground, isInView ? transmit(craft, trouble.fault) : null);
  return startDueFault({ ...craft, ground, trouble, schedule });
};
