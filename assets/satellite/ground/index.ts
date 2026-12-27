// The ground station. It knows only what it has received and what it has sent, and
// works out the rest: where the satellite should be, when the signal should
// change, and whether something is wrong. It never learns what is broken.
import { type Orbit, STEP, type World, angularRate, isHidden, stepFree } from "../physics/index.ts";
import type { Command, OrbitName, Pointing, Telemetry } from "../protocol/index.ts";

export type Ordered = { readonly orbit: OrbitName; readonly pointing: Pointing };

export type Ground = {
  // Commands waiting for a signal.
  readonly pending: Command;
  // What the satellite has been sent.
  readonly ordered: Ordered;
  // Whether another orbit was ordered that no frame has shown the effect of yet.
  readonly orbitUnconfirmed: boolean;
  // The last frame received, new or repeated.
  readonly frame: Telemetry;
  readonly locked: boolean;
  // Where the satellite should be now, if it has coasted since the last new frame.
  readonly predicted: Orbit;
  // How long the same frame has been arriving again and again.
  readonly repeatSeconds: number;
  readonly silentSeconds: number;
  // The part of the silence for which the satellite should have been in view.
  readonly overdueSeconds: number;
  // Something is wrong. Stays on until a new frame says otherwise.
  readonly alarm: boolean;
};

// How long a frame may repeat, or be overdue, before something is wrong.
const PATIENCE_SECONDS = 1.5;
// "In view" for that purpose leaves room beside the planet for a rough prediction.
const CLEAR_VIEW = 1.1;
// Longer than the satellite is ever behind the planet. This is all there is to go
// by when it may have changed orbit out of sight.
const MAX_SILENT_SECONDS = 6;
// How close to its target a satellite is that has finished changing orbit.
const STEADY = { radius: 1, speed: 0.1 };

const orbitOf = ({ radius, radialSpeed, momentum, angle }: Orbit): Orbit => ({ radius, radialSpeed, momentum, angle });

export const initialGround = (world: World, frame: Telemetry, ordered: Ordered, pending: Command = {}): Ground => ({
  pending,
  // Picked out, because a caller may pass the satellite's whole flight state.
  ordered: { orbit: ordered.orbit, pointing: ordered.pointing },
  orbitUnconfirmed: false,
  frame,
  locked: !isHidden(world, frame.radius, frame.angle),
  predicted: orbitOf(frame),
  repeatSeconds: 0,
  silentSeconds: 0,
  overdueSeconds: 0,
  alarm: false,
});

export const queue = (ground: Ground, order: Command): Ground => ({
  ...ground,
  pending: { ...ground.pending, ...order },
});

export const isWaiting = ({ pending }: Ground): boolean => Object.keys(pending).length > 0;

// Everything that was waiting has gone out.
export const markSent = (ground: Ground): Ground => {
  const { orbit, pointing } = ground.pending;
  return {
    ...ground,
    pending: {},
    ordered: { orbit: orbit ?? ground.ordered.orbit, pointing: pointing ?? ground.ordered.pointing },
    orbitUnconfirmed: ground.orbitUnconfirmed || (orbit !== undefined && orbit !== ground.ordered.orbit),
  };
};

// Whether the satellite can be expected to keep to the orbit it was last seen in.
const isPredictable = ({ frame, orbitUnconfirmed }: Ground): boolean =>
  !orbitUnconfirmed &&
  Math.abs(frame.radius - frame.targetRadius) < STEADY.radius &&
  Math.abs(frame.radialSpeed) < STEADY.speed;

const isInClearView = ({ planet, observer }: World, { radius, angle }: Orbit): boolean =>
  !isHidden({ planet: { ...planet, radius: planet.radius * CLEAR_VIEW }, observer }, radius, angle);

const hearNew = (ground: Ground, frame: Telemetry): Ground => ({
  ...ground,
  frame,
  orbitUnconfirmed: false,
  locked: true,
  predicted: orbitOf(frame),
  repeatSeconds: 0,
  silentSeconds: 0,
  overdueSeconds: 0,
  alarm: frame.status === "safeMode",
});

const hearRepeat = (ground: Ground, predicted: Orbit): Ground => {
  const repeatSeconds = ground.repeatSeconds + STEP;
  return {
    ...ground,
    locked: true,
    predicted,
    repeatSeconds,
    silentSeconds: 0,
    overdueSeconds: 0,
    alarm: ground.alarm || repeatSeconds > PATIENCE_SECONDS,
  };
};

// Keeps `repeatSeconds`, so a hung frame that survives occultation alarms sooner.
const hearNothing = (world: World, ground: Ground, predicted: Orbit): Ground => {
  const silentSeconds = ground.silentSeconds + STEP;
  const isOverdue = isPredictable(ground) && isInClearView(world, predicted);
  const overdueSeconds = isOverdue ? ground.overdueSeconds + STEP : 0;
  const isTooLong = overdueSeconds > PATIENCE_SECONDS || silentSeconds > MAX_SILENT_SECONDS;
  return { ...ground, locked: false, predicted, silentSeconds, overdueSeconds, alarm: ground.alarm || isTooLong };
};

// One step of listening. `received` is null when no signal arrives.
export const listen = (world: World, ground: Ground, received: Telemetry | null): Ground => {
  if (received !== null && received.frameNumber !== ground.frame.frameNumber) return hearNew(ground, received);
  const predicted = stepFree(world.planet, ground.predicted, 0);
  return received === null ? hearNothing(world, ground, predicted) : hearRepeat(ground, predicted);
};

// Seconds until the satellite goes behind the planet or comes back. Unknown when
// it is not where it should be.
export const predictSignalChange = (world: World, { predicted, locked }: Ground): number | "never" | "unknown" => {
  const hidden = isHidden(world, predicted.radius, predicted.angle);
  if (hidden === locked) return "unknown";
  for (let ahead = 1; ahead <= 360; ahead += 1) {
    if (isHidden(world, predicted.radius, predicted.angle + ahead) !== hidden) return ahead / angularRate(predicted);
  }
  return "never";
};
