// The satellite's flight simulation. Pure: every function takes a state and
// returns values or a new state. main.js owns the clock, the page and storage.
//
// Lengths are SVG units in the drawing, times are seconds, angles are degrees.
// The orbit is a circle seen almost edge-on, so it is drawn as an ellipse.

export const STEP = 1 / 120;
export const ORBITS = { low: 104, middle: 136, high: 160 };
export const POINTINGS = ["sun", "planet", "travel"];

const PLANET_RADIUS = 66;
const VIEW_TILT = 40 / 136;
const VIEW_ROLL = -18;
const START_ANGLE = 45;

// Gravity, chosen so that the middle orbit takes 24 seconds.
const GRAVITY = (4 * Math.PI ** 2 * ORBITS.middle ** 3) / 24 ** 2;
const ENGINE_ACCELERATION = 1.6;
const TRIM_SECONDS = 1.5;

const JET_ACCELERATION = 150;
const MAX_SLEW_RATE = 100;
// Above this error the cold gas jets turn the satellite. Below it, reaction
// wheels hold it on target without firing anything.
const SLEW_THRESHOLD = 12;

// Wheel load is a fraction of the most the wheels can store. Facing the planet or
// forward is a steady turn in the orbit plane, which takes no torque to keep up,
// so tracking adds nothing. It only looks uneven because of the viewing angle.
// What loads the wheels is a constant disturbance, sped up from the hours it
// would really take, and a main engine that pushes slightly off center.
const DISTURBANCE_LOAD_RATE = 0.012;
const BURN_LOAD_RATE = 0.04;
const FULL_LOAD = 0.8;
// Enough room for the longest orbit change, which cannot stop to unload.
const MAX_LOAD_BEFORE_BURN = 0.45;
const EMPTY_LOAD = 0.1;
const UNLOAD_RATE = 0.35;
const PULSE = { period: 0.6, on: 0.25 };

// What can break. Each fault has one fix, and leaves its own trace in the
// telemetry: that trace is the puzzle, so keep them distinct.
export const FAULTS = {
  // The wheels soak up the push until they are full, then the satellite spins.
  stuckJet: { fix: "closeValves", cause: "a jet valve was stuck open", hint: "compare the jets with the wheel load" },
  // Nothing holds the satellite on target, and the wheel load stops changing.
  stoppedWheel: { fix: "restartWheels", cause: "a reaction wheel had stopped", hint: "watch the pointing error" },
  // The readout repeats its last values while the satellite flies on.
  hungComputer: { fix: "reboot", cause: "the flight computer had hung", hint: "check that every reading still changes" },
  // No signal, even in plain view.
  deadRadio: { fix: "switchRadio", cause: "the main radio had died", hint: "compare the signal with where the satellite is" },
};
const FIX_SECONDS = 2;
const STUCK_JET_LOAD_RATE = 0.12;
const SPIN = { stuckJet: 25, stoppedWheel: 4 };
const SPIN_UP_SECONDS = 1;

const radians = (degrees) => (degrees * Math.PI) / 180;
const degrees = (angle) => (angle * 180) / Math.PI;
const wrap = (angle) => angle - 360 * Math.round(angle / 360);

const circularMomentum = (radius) => Math.sqrt(GRAVITY * radius);

export const initialState = () => ({
  radius: ORBITS.middle,
  radialSpeed: 0,
  momentum: circularMomentum(ORBITS.middle),
  angle: START_ANGLE,
  // circular -> align -> firstBurn -> coast -> secondBurn -> circular
  phase: "circular",
  targetRadius: ORBITS.middle,
  attitude: 0,
  attitudeRate: 0,
  slewing: false,
  jets: 0,
  previousGoal: 0,
  wheelLoad: 0.3,
  unloading: false,
  unloadSeconds: 0,
  unload: false,
  orbit: "middle",
  pointing: "sun",
  pending: {},
  fault: "none",
  faultSeconds: 0,
  heldReadout: null,
  fix: "none",
  fixSeconds: 0,
  fixResult: "none",
  recoveries: 0,
});

export const isFaulted = ({ fault }) => fault !== "none";

// Turns a point or direction in the orbit plane into the drawing's axes.
const toView = (across, away) => {
  const y = away * VIEW_TILT;
  const roll = radians(VIEW_ROLL);
  return {
    x: across * Math.cos(roll) - y * Math.sin(roll),
    y: across * Math.sin(roll) + y * Math.cos(roll),
  };
};

// Position relative to the planet's center. `near` is the half in front of it.
export const project = (radius, angle) => {
  const away = radius * Math.sin(radians(angle));
  return { ...toView(radius * Math.cos(radians(angle)), away), near: away >= 0 };
};

const isHidden = (radius, angle) => {
  const { x, y, near } = project(radius, angle);
  return !near && Math.hypot(x, y) < PLANET_RADIUS;
};

export const hasSignal = (state) => !isHidden(state.radius, state.angle);

const velocityInView = ({ radius, radialSpeed, momentum, angle }) => {
  const along = momentum / radius;
  const [cos, sin] = [Math.cos(radians(angle)), Math.sin(radians(angle))];
  return toView(radialSpeed * cos - along * sin, radialSpeed * sin + along * cos);
};

const isRaising = (state) => state.targetRadius > state.radius;
export const isBurning = ({ phase }) => phase === "firstBurn" || phase === "secondBurn";

// The attitude that aims the dish along a direction. The logo is drawn with the
// dish at the upper left, which is also where the planet's light comes from, so
// attitude 0 points at the sun.
const aim = ({ x, y }) => degrees(Math.atan2(y, x)) + 135;

const goalAttitude = (state) => {
  if (state.phase !== "circular") {
    // The engine is opposite the dish, so facing forward speeds the satellite up.
    return aim(velocityInView(state)) + (state.burnDirection > 0 ? 0 : 180);
  }
  // Safe mode faces the sun, to keep the batteries charged.
  if (state.pointing === "sun" || isFaulted(state)) return 0;
  if (state.pointing === "travel") return aim(velocityInView(state));
  const { x, y } = project(state.radius, state.angle);
  return aim({ x: -x, y: -y });
};

export const pointingError = (state) => Math.abs(wrap(goalAttitude(state) - state.attitude));

const stepAttitude = (state) => {
  const goal = goalAttitude(state);
  const error = wrap(goal - state.attitude);
  const goalRate = wrap(goal - state.previousGoal) / STEP;
  // A new command moves the goal at once, which is not a rate to match.
  const trackRate = Math.abs(goalRate) > 2 * MAX_SLEW_RATE ? 0 : goalRate;

  if (!state.slewing && Math.abs(error) < SLEW_THRESHOLD) {
    const move = trackRate * STEP + error * Math.min(1, 8 * STEP);
    return { ...state, previousGoal: goal, attitude: wrap(state.attitude + move), attitudeRate: trackRate, jets: 0 };
  }

  // Turn as fast as still allows stopping on the goal, coasting in between.
  const stoppable = Math.sqrt(1.2 * JET_ACCELERATION * Math.abs(error));
  const wanted = trackRate + Math.sign(error) * Math.min(MAX_SLEW_RATE, stoppable);
  const rateError = wanted - state.attitudeRate;
  const fires = Math.abs(rateError) > (state.jets === Math.sign(rateError) ? 2 : 12);
  const jets = fires ? Math.sign(rateError) : 0;
  const attitudeRate = state.attitudeRate + jets * JET_ACCELERATION * STEP;
  const settled = Math.abs(error) < 2 && Math.abs(attitudeRate - trackRate) < 25;
  return {
    ...state,
    previousGoal: goal,
    attitude: wrap(state.attitude + attitudeRate * STEP),
    attitudeRate,
    jets: settled ? 0 : jets,
    slewing: !settled,
  };
};

const energy = ({ radius, radialSpeed, momentum }) =>
  (radialSpeed ** 2 + (momentum / radius) ** 2) / 2 - GRAVITY / radius;

// The orbit the satellite would follow if the engine stayed off.
const orbitShape = (state) => {
  const size = state.momentum ** 2 / GRAVITY;
  const cos = size / state.radius - 1;
  const sin = (state.radialSpeed * state.momentum) / GRAVITY;
  return { size, eccentricity: Math.hypot(cos, sin), closest: state.angle - degrees(Math.atan2(sin, cos)) };
};

export const orbitPath = (state, points = 90) => {
  const { size, eccentricity, closest } = orbitShape(state);
  return Array.from({ length: points }, (_, i) => {
    const angle = (i * 360) / points;
    return project(size / (1 + eccentricity * Math.cos(radians(angle - closest))), angle);
  });
};

// An orbit change is two burns: one to reach the new height on the far side, and
// one there to stay at it.
const nextPhase = (state) => {
  const direction = state.burnDirection;
  switch (state.phase) {
    case "circular": {
      if (isFaulted(state)) return state;
      const targetRadius = ORBITS[state.orbit];
      if (targetRadius === state.targetRadius || state.unloading) return state;
      if (state.wheelLoad > MAX_LOAD_BEFORE_BURN) return { ...state, unload: true };
      const raising = isRaising({ ...state, targetRadius });
      return { ...state, targetRadius, phase: "align", burnDirection: raising ? 1 : -1 };
    }
    case "align":
      return !state.slewing && pointingError(state) < 3 ? { ...state, phase: "firstBurn" } : state;
    case "firstBurn": {
      const { size, eccentricity } = orbitShape(state);
      const reach = size / (1 - direction * eccentricity);
      return direction * (reach - state.targetRadius) >= 0 ? { ...state, phase: "coast" } : state;
    }
    case "coast":
      return direction * state.radialSpeed <= 0 ? { ...state, phase: "secondBurn" } : state;
    case "secondBurn":
      return direction * (energy(state) + GRAVITY / (2 * state.targetRadius)) >= 0
        ? { ...state, phase: "circular" }
        : state;
    default:
      throw new Error(`unknown phase: ${state.phase}`);
  }
};

const stepOrbit = (state) => {
  if (state.phase === "circular" || state.phase === "align") {
    // Trim out what the burns left over, and hold the height.
    const radius = state.radius + ((state.targetRadius - state.radius) * STEP) / TRIM_SECONDS;
    const held = state.phase === "align" ? state.radius : radius;
    const momentum = circularMomentum(held);
    return { ...state, radius: held, radialSpeed: 0, momentum, angle: state.angle + degrees(momentum / held ** 2) * STEP };
  }

  const { radius, radialSpeed, momentum } = state;
  const along = momentum / radius;
  const push = isBurning(state) ? (state.burnDirection * ENGINE_ACCELERATION) / Math.hypot(radialSpeed, along) : 0;
  const nextSpeed = radialSpeed + (along ** 2 / radius - GRAVITY / radius ** 2 + push * radialSpeed) * STEP;
  const nextMomentum = momentum + radius * push * along * STEP;
  const nextRadius = radius + nextSpeed * STEP;
  return {
    ...state,
    radius: nextRadius,
    radialSpeed: nextSpeed,
    momentum: nextMomentum,
    angle: state.angle + degrees(nextMomentum / nextRadius ** 2) * STEP,
  };
};

// The jets take the load off in pulses, against the wheels as they spin down, so
// the satellite stays on target. Slews and orbit changes go first.
const stepWheels = (state) => {
  const added = (DISTURBANCE_LOAD_RATE + (isBurning(state) ? BURN_LOAD_RATE : 0)) * STEP;
  const wheelLoad = Math.min(1, state.wheelLoad + added);
  if (state.slewing || state.phase !== "circular" || isFaulted(state)) return { ...state, wheelLoad };

  if (!state.unloading) {
    const wanted = state.unload || wheelLoad >= FULL_LOAD;
    return { ...state, wheelLoad, unload: false, unloading: wanted && canUnload(state), unloadSeconds: 0 };
  }
  const firing = state.unloadSeconds % PULSE.period < PULSE.on;
  const left = wheelLoad - (firing ? UNLOAD_RATE * STEP : 0);
  return {
    ...state,
    wheelLoad: left,
    jets: firing ? -1 : 0,
    unloadSeconds: state.unloadSeconds + STEP,
    unloading: left > EMPTY_LOAD,
  };
};

export const canUnload = ({ wheelLoad }) => wheelLoad > 2 * EMPTY_LOAD;

// Turns freely, away from the sun, at the rate the fault causes.
const spin = (state, direction) => {
  const rate = direction * SPIN[state.fault];
  const attitudeRate = state.attitudeRate + ((rate - state.attitudeRate) * STEP) / SPIN_UP_SECONDS;
  return {
    ...state,
    attitudeRate,
    attitude: wrap(state.attitude + attitudeRate * STEP),
    previousGoal: goalAttitude(state),
    slewing: false,
    jets: 0,
  };
};

// Turning and wheels together, because most faults break how they cooperate.
const stepControl = (state) => {
  switch (state.fault) {
    case "stuckJet": {
      const wheelLoad = Math.min(1, state.wheelLoad + STUCK_JET_LOAD_RATE * STEP);
      // The stuck jet pushes counterclockwise.
      return wheelLoad < 1 ? { ...stepAttitude(state), wheelLoad } : { ...spin(state, -1), wheelLoad };
    }
    case "stoppedWheel":
      return spin(state, state.attitude < 0 ? -1 : 1);
    case "hungComputer":
      return { ...state, attitudeRate: 0, slewing: false, jets: 0 };
    default:
      return stepWheels(stepAttitude(state));
  }
};

// Starts only from quiet flight in view, so that every symptom comes from the
// fault itself. Returns the state unchanged when it cannot start yet.
export const startFault = (state, fault) =>
  isFaulted(state) || !isSettled(state) || !hasSignal(state)
    ? state
    : { ...state, fault, faultSeconds: 0, heldReadout: telemetry(state), fix: "none", fixResult: "none" };

const stepFault = (state) => {
  if (!isFaulted(state)) return state;
  const timed = { ...state, faultSeconds: state.faultSeconds + STEP };
  if (state.fix === "none") return timed;
  if (state.fixSeconds < FIX_SECONDS) return { ...timed, fixSeconds: state.fixSeconds + STEP, fixResult: "none" };
  const works = FAULTS[state.fault].fix === state.fix;
  return {
    ...timed,
    fix: "none",
    fixSeconds: 0,
    fixResult: works ? "worked" : "failed",
    fault: works ? "none" : state.fault,
    recoveries: state.recoveries + (works ? 1 : 0),
  };
};

// Commands sent with no signal wait on the ground until it is back.
export const command = (state, order) =>
  hasSignal(state) ? { ...state, ...order } : { ...state, pending: { ...state.pending, ...order } };

export const requested = ({ orbit, pointing, fix, pending }) => ({ orbit, pointing, fix, ...pending });
export const isWaiting = ({ pending }) => Object.keys(pending).length > 0;

const deliver = (state) =>
  isWaiting(state) && hasSignal(state) ? { ...state, ...state.pending, pending: {} } : state;

export const step = (state) => stepOrbit(stepControl(nextPhase(stepFault(deliver(state)))));

const isQuiet = (state) =>
  state.phase === "circular" &&
  !state.slewing &&
  !state.unloading &&
  !state.unload &&
  !isWaiting(state) &&
  ORBITS[state.orbit] === state.targetRadius &&
  Math.abs(state.radius - state.targetRadius) < 0.1 &&
  pointingError(state) < SLEW_THRESHOLD;

// Nothing more will happen without a command. A fault waits for its fix.
export const isSettled = (state) =>
  isFaulted(state) ? state.fix === "none" && !isWaiting(state) : isQuiet(state);

// Seconds until the signal is lost or comes back, or null if it never changes.
const signalChange = (state) => {
  const hidden = isHidden(state.radius, state.angle);
  const rate = degrees(state.momentum / state.radius ** 2);
  for (let ahead = 1; ahead <= 360; ahead += 1) {
    if (isHidden(state.radius, state.angle + ahead) !== hidden) return ahead / rate;
  }
  return null;
};

const describe = (state) => {
  if (isFaulted(state)) return "Safe mode";
  if (isBurning(state)) return "Main burn";
  if (state.slewing) return "Slewing";
  if (state.unloading) return "Unloading";
  return state.phase === "circular" ? "Nominal" : "Coasting";
};

export const telemetry = (state) => {
  if (state.fault === "hungComputer") return state.heldReadout;
  const dead = state.fault === "deadRadio";
  const signal = hasSignal(state) && !dead;
  const change = signalChange(state);
  const next = change === null ? "Never" : `${Math.ceil(change)} s`;
  return {
    orbit: String(Math.floor((state.angle - START_ANGLE) / 360) + 1),
    altitude: `${((state.radius - PLANET_RADIUS) / PLANET_RADIUS).toFixed(2)} radii`,
    status: describe(state),
    jets: state.jets !== 0 || state.fault === "stuckJet" ? "Firing" : "Off",
    error: `${Math.round(pointingError(state))}°`,
    wheels: `${Math.round(state.wheelLoad * 100)}%`,
    signal: signal ? "Locked" : "Lost",
    nextLabel: signal ? "Signal loss in" : "Signal back in",
    next: dead ? "Unknown" : next,
  };
};

// Reads a saved state. Anything malformed gives the initial state instead, so a
// bad value in storage cannot strand the satellite. An unfinished orbit change is
// saved as numbers like the rest and carries on. A fault does not: somebody coming
// back finds a working satellite.
export const restore = (text) => {
  const fresh = initialState();
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {
    return fresh;
  }
  if (saved === null || typeof saved !== "object") return fresh;

  const isOrbit = (value) => Object.hasOwn(ORBITS, value);
  const isPointing = (value) => POINTINGS.includes(value);
  const pending = saved.pending ?? {};
  const numbers = Object.keys(fresh).filter((key) => typeof fresh[key] === "number");
  const valid =
    numbers.every((key) => Number.isFinite(saved[key])) &&
    saved.radius > 90 && saved.radius < 200 &&
    saved.momentum > 0 &&
    Object.values(ORBITS).includes(saved.targetRadius) &&
    ["circular", "align", "firstBurn", "coast", "secondBurn"].includes(saved.phase) &&
    (saved.phase === "circular" || Math.abs(saved.burnDirection) === 1) &&
    saved.recoveries >= 0 && saved.wheelLoad >= 0 && saved.wheelLoad <= 1 &&
    ["slewing", "unloading", "unload"].every((key) => typeof saved[key] === "boolean") &&
    (pending.unload === undefined || pending.unload === true) &&
    isOrbit(saved.orbit) && isPointing(saved.pointing) &&
    (pending.orbit === undefined || isOrbit(pending.orbit)) &&
    (pending.pointing === undefined || isPointing(pending.pointing));
  if (!valid) return fresh;
  const { fault, faultSeconds, heldReadout, fix, fixSeconds, fixResult } = fresh;
  const { fix: _waitingFix, fixResult: _waitingResult, ...kept } = pending;
  return { ...fresh, ...saved, pending: kept, fault, faultSeconds, heldReadout, fix, fixSeconds, fixResult };
};
