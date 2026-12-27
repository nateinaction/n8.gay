// The flight computer. Each step it reads the sensors and answers with orders for
// the actuators. It knows nothing else: not what is really happening, and not that
// faults exist, only that a reading can disagree with what it expected.
import {
  type Motion,
  STEP,
  type World,
  degrees,
  energy,
  orbitShape,
  project,
  velocityInView,
  wrap,
} from "../physics/index.ts";
import type { OrbitName, Pointing, Status, Telemetry } from "../protocol/index.ts";

export const ORBITS: Readonly<Record<OrbitName, number>> = { low: 104, middle: 136, high: 160 };

const ENGINE_ACCELERATION = 1.6;
export const JET_ACCELERATION = 150;
const MAX_SLEW_RATE = 100;
// Above this error the cold gas jets turn the satellite. Below it, reaction
// wheels hold it on target without firing anything.
const SLEW_THRESHOLD = 12;
// What the wheels manage by themselves in safe mode, which leaves the jets off.
const WHEEL_TURN = { maxRate: 30, acceleration: 40 };

const FULL_LOAD = 0.8;
// Enough room for the longest orbit change, which cannot stop to unload.
const MAX_LOAD_BEFORE_BURN = 0.45;
const EMPTY_LOAD = 0.1;
export const UNLOAD_RATE = 0.35;
const PULSE = { period: 0.6, on: 0.25 };

// Facing the planet or forward is a steady turn in the orbit plane, which takes
// no torque to keep up, so tracking adds nothing to the wheels. It only looks
// uneven because of the viewing angle. What loads them is a constant disturbance,
// sped up from the hours it would really take, and a main engine that pushes
// slightly off center.
export const DISTURBANCE_LOAD_RATE = 0.012;
export const BURN_LOAD_RATE = 0.04;

// Full wheels cannot soak up any more, so the disturbance slowly turns the
// satellite instead.
const FULL_WHEELS_RATE = -4;
const SPIN_UP_SECONDS = 1;
export const spinUp = (from: number, to: number): number => from + ((to - from) * STEP) / SPIN_UP_SECONDS;
export const driftWithFullWheels = (attitudeRate: number): number => spinUp(attitudeRate, FULL_WHEELS_RATE);

// How far a reading may be from the expected one, and how long the readings must
// disagree with the current mode before it changes.
const LOAD_TOLERANCE = (DISTURBANCE_LOAD_RATE / 2) * STEP;
const RATE_TOLERANCE = 0.1;
const DOUBT_SECONDS = 0.5;

export type Direction = -1 | 1;
export type Jets = -1 | 0 | 1;

// An orbit change is two burns: one to reach the new height on the far side, and
// one there to stay at it. `direction` is 1 to climb and -1 to descend.
export type TransferPhase = "align" | "firstBurn" | "coast" | "secondBurn";
export type Maneuver =
  | { readonly phase: "circular" }
  | { readonly phase: TransferPhase; readonly direction: Direction };

export type Health = {
  readonly safeMode: boolean;
  // How long the readings have disagreed with the mode.
  readonly doubtSeconds: number;
  // How long the wheels and the turn rate have done as expected, up to the point
  // where that is enough to trust them.
  readonly steadySeconds: number;
  // What the sensors should read next, if everything does as ordered.
  readonly expectedLoad: number;
  readonly expectedRate: number;
};

export type Flight = {
  readonly maneuver: Maneuver;
  readonly targetRadius: number;
  readonly orbit: OrbitName;
  readonly pointing: Pointing;
  readonly slewing: boolean;
  readonly jets: Jets;
  readonly previousGoal: number;
  readonly unload: boolean;
  readonly unloading: boolean;
  readonly unloadSeconds: number;
  readonly health: Health;
};

export type Sensors = Motion & {
  readonly jetsFiring: boolean;
  readonly transmitterFailed: boolean;
};

export type Actuators = {
  // The jets speed a turn up or slow it down. The wheels turn by an exact amount.
  readonly turn:
    | { readonly by: "jets"; readonly jets: Jets }
    | { readonly by: "wheels"; readonly degrees: number; readonly rate: number };
  // Whether the jets push against the wheels as they spin down.
  readonly unload: boolean;
  // Hold a circular orbit, or fall freely with the engine pushing along the path.
  readonly orbit: { readonly holdRadius: number } | { readonly thrust: number };
};

export const initialHealth = ({ wheelLoad, attitudeRate }: Motion): Health => ({
  safeMode: false,
  doubtSeconds: 0,
  steadySeconds: 0,
  expectedLoad: Math.min(1, wheelLoad + DISTURBANCE_LOAD_RATE * STEP),
  expectedRate: attitudeRate,
});

export const initialFlight = (motion: Motion): Flight => ({
  maneuver: { phase: "circular" },
  targetRadius: ORBITS.middle,
  orbit: "middle",
  pointing: "sun",
  slewing: false,
  jets: 0,
  previousGoal: 0,
  unload: false,
  unloading: false,
  unloadSeconds: 0,
  health: initialHealth(motion),
});

const signOf = (value: number): Jets => {
  if (value > 0) return 1;
  return value < 0 ? -1 : 0;
};

export const isBurning = ({ maneuver }: Flight): boolean =>
  maneuver.phase === "firstBurn" || maneuver.phase === "secondBurn";

// The attitude that aims the dish along a direction. The logo is drawn with the
// dish at the upper left, which is also where the planet's light comes from, so
// attitude 0 points at the sun.
const aim = (x: number, y: number): number => degrees(Math.atan2(y, x)) + 135;

const goalAttitude = (world: World, flight: Flight, sensors: Sensors): number => {
  const forward = () => {
    const { x, y } = velocityInView(world.observer, sensors);
    return aim(x, y);
  };
  // Safe mode faces the sun, unless the satellite is already mid-transfer.
  if (flight.health.safeMode && (flight.maneuver.phase === "circular" || flight.maneuver.phase === "align")) return 0;
  if (flight.maneuver.phase !== "circular") {
    // The engine is opposite the dish, so facing forward speeds the satellite up.
    return forward() + (flight.maneuver.direction > 0 ? 0 : 180);
  }
  if (flight.pointing === "sun") return 0;
  if (flight.pointing === "travel") return forward();
  const { x, y } = project(world.observer, sensors.radius, sensors.angle);
  return aim(-x, -y);
};

const pointingError = (world: World, flight: Flight, sensors: Sensors): number =>
  Math.abs(wrap(goalAttitude(world, flight, sensors) - sensors.attitude));

const clamp = (value: number, limit: number): number => Math.max(-limit, Math.min(limit, value));

// Whether the wheels or the turn rate do something they were not told to.
const movesOddly = ({ expectedLoad, expectedRate }: Health, sensors: Sensors): boolean => {
  const loadsOddly = Math.abs(sensors.wheelLoad - expectedLoad) > LOAD_TOLERANCE;
  const turnsOddly = Math.abs(sensors.attitudeRate - expectedRate) > RATE_TOLERANCE;
  return loadsOddly || turnsOddly;
};

// Enters safe mode when the readings stay odd, and leaves it when they stay good.
const checkHealth = (flight: Flight, sensors: Sensors): Flight => {
  const isMovingOddly = movesOddly(flight.health, sensors);
  const steadySeconds = isMovingOddly ? 0 : Math.min(DOUBT_SECONDS, flight.health.steadySeconds + STEP);
  const health = { ...flight.health, steadySeconds };
  if ((isMovingOddly || sensors.transmitterFailed) === health.safeMode)
    return { ...flight, health: { ...health, doubtSeconds: 0 } };
  const doubtSeconds = health.doubtSeconds + STEP;
  return doubtSeconds < DOUBT_SECONDS
    ? { ...flight, health: { ...health, doubtSeconds } }
    : { ...flight, health: { ...health, safeMode: !health.safeMode, doubtSeconds: 0 } };
};

// In safe mode the jets may be what is broken, unless the satellite has kept moving
// as expected. Then the trouble is somewhere else, such as in the radio.
const trustsJets = ({ safeMode, steadySeconds }: Health): boolean => !safeMode || steadySeconds >= DOUBT_SECONDS;

// The rate at which the satellite should be turning after an order.
const orderedRate = (turn: Actuators["turn"], { attitudeRate }: Sensors, areWheelsFull: boolean): number => {
  if (turn.by === "jets") return attitudeRate + turn.jets * JET_ACCELERATION * STEP;
  return areWheelsFull ? driftWithFullWheels(attitudeRate) : turn.rate;
};

type Steering = { readonly flight: Flight; readonly turn: Actuators["turn"] };

// With something broken, firing the jets could make it worse.
const steerWithWheels = (flight: Flight, sensors: Sensors, goal: number): Steering => {
  const wanted = clamp(wrap(goal - sensors.attitude), WHEEL_TURN.maxRate);
  const change = clamp(wanted - sensors.attitudeRate, WHEEL_TURN.acceleration * STEP);
  const rate = sensors.attitudeRate + change;
  return {
    flight: { ...flight, previousGoal: goal, jets: 0, slewing: false },
    turn: { by: "wheels", degrees: rate * STEP, rate },
  };
};

const steer = (world: World, flight: Flight, sensors: Sensors): Steering => {
  const goal = goalAttitude(world, flight, sensors);
  if (flight.health.safeMode) return steerWithWheels(flight, sensors, goal);
  const error = wrap(goal - sensors.attitude);
  const goalRate = wrap(goal - flight.previousGoal) / STEP;
  // A new command moves the goal at once, which is not a rate to match.
  const trackRate = Math.abs(goalRate) > 2 * MAX_SLEW_RATE ? 0 : goalRate;

  if (!flight.slewing && Math.abs(error) < SLEW_THRESHOLD) {
    return {
      flight: { ...flight, previousGoal: goal, jets: 0 },
      turn: { by: "wheels", degrees: trackRate * STEP + error * Math.min(1, 8 * STEP), rate: trackRate },
    };
  }

  // Turn as fast as still allows stopping on the goal, coasting in between.
  const stoppable = Math.sqrt(1.2 * JET_ACCELERATION * Math.abs(error));
  const wanted = trackRate + Math.sign(error) * Math.min(MAX_SLEW_RATE, stoppable);
  const rateError = wanted - sensors.attitudeRate;
  const fires = Math.abs(rateError) > (flight.jets === signOf(rateError) ? 2 : 12);
  const jets = fires ? signOf(rateError) : 0;
  const nextRate = sensors.attitudeRate + jets * JET_ACCELERATION * STEP;
  const settled = Math.abs(error) < 2 && Math.abs(nextRate - trackRate) < 25;
  return {
    flight: { ...flight, previousGoal: goal, jets: settled ? 0 : jets, slewing: !settled },
    turn: { by: "jets", jets },
  };
};

const startTransfer = (flight: Flight, sensors: Sensors): Flight => {
  if (flight.health.safeMode) return flight;
  const targetRadius = ORBITS[flight.orbit];
  if (targetRadius === flight.targetRadius || flight.unloading) return flight;
  if (sensors.wheelLoad > MAX_LOAD_BEFORE_BURN) return { ...flight, unload: true };
  return { ...flight, targetRadius, maneuver: { phase: "align", direction: targetRadius > sensors.radius ? 1 : -1 } };
};

const isPhaseDone = (world: World, flight: Flight, sensors: Sensors, phase: TransferPhase, direction: Direction) => {
  const { planet } = world;
  switch (phase) {
    case "align":
      return !flight.health.safeMode && !flight.slewing && pointingError(world, flight, sensors) < 3;
    case "firstBurn": {
      const { size, eccentricity } = orbitShape(planet, sensors);
      return direction * (size / (1 - direction * eccentricity) - flight.targetRadius) >= 0;
    }
    case "coast":
      return direction * sensors.radialSpeed <= 0;
    case "secondBurn":
      return direction * (energy(planet, sensors) + planet.gravity / (2 * flight.targetRadius)) >= 0;
  }
};

const NEXT_PHASE = {
  align: "firstBurn",
  firstBurn: "coast",
  coast: "secondBurn",
  secondBurn: "circular",
} as const satisfies Record<TransferPhase, Maneuver["phase"]>;

const navigate = (world: World, flight: Flight, sensors: Sensors): Flight => {
  const { maneuver } = flight;
  if (maneuver.phase === "circular") return startTransfer(flight, sensors);
  if (!isPhaseDone(world, flight, sensors, maneuver.phase, maneuver.direction)) return flight;
  const phase = NEXT_PHASE[maneuver.phase];
  return { ...flight, maneuver: phase === "circular" ? { phase } : { phase, direction: maneuver.direction } };
};

const steerOrbit = ({ maneuver, targetRadius }: Flight, { radius }: Sensors): Actuators["orbit"] => {
  switch (maneuver.phase) {
    case "circular":
      return { holdRadius: targetRadius };
    case "align":
      // Hold the height until the engine points the right way.
      return { holdRadius: radius };
    case "coast":
      return { thrust: 0 };
    case "firstBurn":
    case "secondBurn":
      return { thrust: maneuver.direction * ENGINE_ACCELERATION };
  }
};

export const canUnload = ({ wheelLoad }: { readonly wheelLoad: number }): boolean => wheelLoad > 2 * EMPTY_LOAD;

// The jets take the load off in pulses, against the wheels as they spin down, so
// the satellite stays on target. Slews and orbit changes go first, except one that
// safe mode is holding back.
const manageWheels = (flight: Flight, sensors: Sensors): { readonly flight: Flight; readonly unload: boolean } => {
  const { phase } = flight.maneuver;
  const isHeldBack = flight.health.safeMode && phase === "align";
  const isBusy = flight.slewing || (phase !== "circular" && !isHeldBack);
  if (isBusy || !trustsJets(flight.health)) return { flight, unload: false };
  if (!flight.unloading) {
    const wanted = flight.unload || sensors.wheelLoad >= FULL_LOAD;
    const unloading = wanted && canUnload(sensors);
    return { flight: { ...flight, unload: false, unloading, unloadSeconds: 0 }, unload: false };
  }
  const firing = flight.unloadSeconds % PULSE.period < PULSE.on;
  return {
    flight: {
      ...flight,
      jets: firing ? -1 : 0,
      unloadSeconds: flight.unloadSeconds + STEP,
      unloading: sensors.wheelLoad - (firing ? UNLOAD_RATE * STEP : 0) > EMPTY_LOAD,
    },
    unload: firing,
  };
};

export const fly = (
  world: World,
  before: Flight,
  sensors: Sensors,
): { readonly flight: Flight; readonly actuators: Actuators } => {
  const navigated = navigate(world, checkHealth(before, sensors), sensors);
  const steering = steer(world, navigated, sensors);
  const { flight, unload } = manageWheels(steering.flight, sensors);
  const orderedLoadRate = (isBurning(flight) ? BURN_LOAD_RATE : 0) - (unload ? UNLOAD_RATE : 0);
  const orderedLoad = Math.min(1, sensors.wheelLoad + orderedLoadRate * STEP);
  const expectedLoad = Math.min(1, orderedLoad + DISTURBANCE_LOAD_RATE * STEP);
  const expectedRate = orderedRate(steering.turn, sensors, orderedLoad >= 1);
  return {
    flight: {
      ...flight,
      health: { ...flight.health, expectedLoad, expectedRate },
    },
    actuators: { turn: steering.turn, unload, orbit: steerOrbit(flight, sensors) },
  };
};

// Nothing left to do, and nothing asked for.
export const isIdle = (world: World, flight: Flight, sensors: Sensors): boolean =>
  flight.maneuver.phase === "circular" &&
  !flight.health.safeMode &&
  !flight.slewing &&
  !flight.unloading &&
  !flight.unload &&
  ORBITS[flight.orbit] === flight.targetRadius &&
  Math.abs(sensors.radius - flight.targetRadius) < 0.1 &&
  pointingError(world, flight, sensors) < SLEW_THRESHOLD;

const describe = (flight: Flight): Status => {
  if (flight.health.safeMode) return "safeMode";
  if (isBurning(flight)) return "mainBurn";
  if (flight.slewing) return "slewing";
  if (flight.unloading) return "unloading";
  return flight.maneuver.phase === "circular" ? "nominal" : "coasting";
};

export const report = (world: World, flight: Flight, sensors: Sensors, frameNumber: number): Telemetry => ({
  frameNumber,
  targetRadius: flight.targetRadius,
  radius: sensors.radius,
  radialSpeed: sensors.radialSpeed,
  momentum: sensors.momentum,
  angle: sensors.angle,
  status: describe(flight),
  jetsFiring: sensors.jetsFiring,
  pointingError: pointingError(world, flight, sensors),
  wheelLoad: sensors.wheelLoad,
});
