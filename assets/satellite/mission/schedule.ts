// When the next fault comes, and which one. Every choice is drawn from the seed
// and counted in steps, so the same seed and inputs always fly the same mission.
import { STEP } from "../physics/index.ts";
import { FAULT_NAMES, type Fault } from "../satellite/index.ts";

// How long flight stays trouble-free after a command or a repair: at least the
// first number, plus up to the second.
const STEPS_PER_SECOND = Math.round(1 / STEP);
const CALM_STEPS = { least: 50 * STEPS_PER_SECOND, spread: 50 * STEPS_PER_SECOND };

export type Schedule = {
  // Where the random sequence has got to: an unsigned 32-bit integer.
  readonly random: number;
  // Steps until the next fault is due. Null until the visitor sends a command,
  // so nobody who just came to read sees a broken satellite.
  readonly calmSteps: number | null;
  // The calm only runs down while somebody has the controls open.
  readonly watched: boolean;
  readonly lastFault: Fault | null;
};

export const initialSchedule = (seed: number): Schedule => ({
  random: seed >>> 0,
  calmSteps: null,
  watched: false,
  lastFault: null,
});

// Mulberry32. Integer arithmetic only, so every engine draws the same numbers.
const draw = (random: number): { readonly bits: number; readonly random: number } => {
  const next = (random + 0x6d2b79f5) >>> 0;
  const mixed = Math.imul(next ^ (next >>> 15), next | 1);
  const stirred = mixed ^ (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61));
  return { bits: (stirred ^ (stirred >>> 14)) >>> 0, random: next };
};

// Maps a 32-bit unsigned draw into [0, count) with exact integer math.
const drawIndex = (random: number, count: number): { readonly index: number; readonly random: number } => {
  const { bits, random: next } = draw(random);
  return { index: Math.floor((bits * count) / 2 ** 32), random: next };
};

export const startCalm = (schedule: Schedule): Schedule => {
  const { index, random } = drawIndex(schedule.random, CALM_STEPS.spread + 1);
  return { ...schedule, random, calmSteps: CALM_STEPS.least + index };
};

export const countDown = (schedule: Schedule): Schedule =>
  schedule.watched && schedule.calmSteps !== null && schedule.calmSteps > 0
    ? { ...schedule, calmSteps: schedule.calmSteps - 1 }
    : schedule;

export const isDue = ({ watched, calmSteps }: Schedule): boolean => watched && calmSteps === 0;

// Never the same fault twice in a row.
export const pickFault = (schedule: Schedule): { readonly fault: Fault; readonly schedule: Schedule } => {
  const names = FAULT_NAMES.filter((name) => name !== schedule.lastFault);
  const { index, random } = drawIndex(schedule.random, names.length);
  const fault = names[index];
  if (fault === undefined) throw new Error("satellite: there is no fault to pick");
  return { fault, schedule: { ...schedule, random } };
};
