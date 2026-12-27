// Flies the homepage satellite: runs the mission against the clock, draws the
// result, and passes on the visitor's commands. layouts/partials/satellite.html
// loads it right after the markup it needs.
import {
  FAULTS,
  STEP,
  type Mission,
  type SceneView,
  canUnload,
  command,
  consoleView,
  hasAlarm,
  hasSignal,
  initialState,
  isFaulted,
  isSettledOnConsole,
  isWaiting,
  requestFault,
  requested,
  restore,
  save,
  sceneView,
  step,
  watch,
} from "../mission/index.ts";
import type { Command } from "../protocol/index.ts";
import { formatReadout } from "./format.ts";
import { type View, findView } from "./view.ts";

const STORAGE_KEY = "satellite";
const READOUT_MS = 100;
// A tab in the background gets no frames. Pick up where it paused.
const MAX_FRAME_SECONDS = 0.1;
// Longer than any orbit change, including the wait for a signal.
const MAX_SKIP_SECONDS = 180;
// With reduced motion, how far to skip ahead for a fault's symptoms to show.
const SYMPTOM_SECONDS = 8;

// The only randomness on the page. The mission draws everything else from it.
const pickSeed = (): number => Math.floor(Math.random() * 2 ** 32);

// Storage throws when the visitor blocks site data. The satellite then just
// starts from the beginning, so there is nothing to report.
const load = (seed: number): Mission => {
  try {
    return restore(localStorage.getItem(STORAGE_KEY), seed);
  } catch {
    return initialState(seed);
  }
};
const store = (state: Mission): void => {
  try {
    localStorage.setItem(STORAGE_KEY, save(state));
  } catch {
    // See load().
  }
};

const skipUntil = (state: Mission, reached: (current: Mission) => boolean): Mission => {
  let current = state;
  for (let i = 0; i < MAX_SKIP_SECONDS / STEP && !reached(current); i += 1) current = step(current);
  return current;
};
const skipToSettled = (state: Mission): Mission => skipUntil(state, isSettledOnConsole);

const skip = (state: Mission, seconds: number): Mission => {
  let current = state;
  for (let i = 0; i < seconds / STEP; i += 1) current = step(current);
  return current;
};

// What to tell the visitor about the change from one state to the next, if
// anything.
const describeChange = (before: Mission, after: Mission): string | null => {
  const [was, now] = [before.trouble, after.trouble];
  if (!hasAlarm(before) && hasAlarm(after)) {
    return "Something is wrong. Read the telemetry, watch the satellite, then pick a fix.";
  }
  if (was.fault !== null && now.fixResult !== was.fixResult && now.fixResult === "worked") {
    const { cause } = FAULTS[was.fault];
    return `Fixed: ${cause}. It took ${Math.round(now.faultSeconds)} s. Faults fixed so far: ${now.recoveries}.`;
  }
  if (now.fault !== null && now.fixResult !== was.fixResult && now.fixResult === "failed") {
    return `That was not it. Hint: ${FAULTS[now.fault].hint}.`;
  }
  if (isWaiting(before) && !isWaiting(after)) {
    return consoleView(after).locked
      ? "Signal is back. Command received."
      : "Command sent, but the satellite did not answer.";
  }
  return null;
};

const JET_NAMES = { "-1": "left", 0: "off", 1: "right", stuck: "stuck" } as const;

const toPath = (points: SceneView["ring"]): string =>
  `M${points.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z`;

const drawSpacecraft = (view: View, state: Mission): void => {
  const scene = sceneView(state);
  const { x, y, near } = scene.position;
  const layer = near ? view.near : view.far;
  if (view.craft.parentNode !== layer) layer.append(view.craft);
  view.craft.setAttribute(
    "transform",
    `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${scene.attitude.toFixed(1)})`,
  );
  view.craft.dataset["engine"] = scene.engineOn ? "on" : "off";
  view.craft.dataset["jets"] = JET_NAMES[scene.jets];
  const shape = toPath(scene.ring);
  for (const ring of view.rings) {
    if (ring.getAttribute("d") !== shape) ring.setAttribute("d", shape);
  }
};

// The fixes take the place of the flight commands during an alarm. Keyboard focus
// follows, or it would be lost with the button that had it.
const showPanel = (view: View, alarm: boolean): void => {
  const [shown, hidden] = alarm ? [view.repairPanel, view.flightPanel] : [view.flightPanel, view.repairPanel];
  if (!shown.inert) return;
  const hadFocus = hidden.contains(document.activeElement);
  shown.inert = false;
  hidden.inert = true;
  if (hadFocus) shown.focus();
};

const drawReadout = (view: View, state: Mission, paused: boolean): void => {
  const readout = formatReadout(consoleView(state));
  const alarm = hasAlarm(state);
  const values = paused && !alarm ? { ...readout, next: "Paused" } : readout;
  for (const { element, name } of view.fields) element.textContent = values[name];
  view.panel.dataset["signal"] = values.signal;
  showPanel(view, alarm);
  const wanted = requested(state);
  for (const { button, order } of view.choices) {
    const chosen = order.orbit === undefined ? order.pointing === wanted.pointing : order.orbit === wanted.orbit;
    button.setAttribute("aria-pressed", String(chosen));
  }
};

type Session = {
  readonly read: () => Mission;
  readonly write: (next: Mission) => void;
  readonly advance: (next: Mission) => void;
  readonly draw: () => void;
  readonly frame: (now: number) => void;
};

type Controls = {
  readonly fly: (order: Command) => void;
  readonly repair: (fix: NonNullable<Command["fix"]>) => void;
  readonly causeFault: () => void;
  readonly unload: () => void;
  readonly onMotionChange: () => void;
  readonly onPagehide: () => void;
};

const bindControls = (view: View, reducedMotion: MediaQueryList, controls: Controls): void => {
  for (const { button, order } of view.choices) button.addEventListener("click", () => controls.fly(order));
  for (const { button, fix } of view.fixes) button.addEventListener("click", () => controls.repair(fix));
  view.fault.addEventListener("click", controls.causeFault);
  view.unload.addEventListener("click", controls.unload);
  reducedMotion.addEventListener("change", controls.onMotionChange);
  addEventListener("pagehide", controls.onPagehide);
};

const describeSending = (state: Mission, isSkipping: boolean): string => {
  if (!hasSignal(state) && !isSkipping) {
    return "No signal. The command will go out when the satellite is back in view.";
  }
  // Only a dead radio is silent in plain view.
  return hasSignal(state) && !consoleView(state).locked
    ? "Command sent, but the satellite did not answer."
    : "Command received.";
};

const createActions = (view: View, reducedMotion: MediaQueryList, session: Session) => {
  const send = (order: Command): void => {
    const state = session.read();
    view.message.textContent = describeSending(state, reducedMotion.matches);
    const next = command(state, order);
    session.write(next);
    if (reducedMotion.matches) session.advance(skipToSettled(watch(next, false)));
    session.draw();
  };

  const fly = (order: Command): void => {
    if (hasAlarm(session.read())) {
      view.message.textContent = "The satellite is not taking orders. Fix the fault first.";
      return;
    }
    send(order);
  };

  const repair = (fix: NonNullable<Command["fix"]>): void => {
    const state = session.read();
    if (!hasAlarm(state)) view.message.textContent = "Nothing is broken right now.";
    else if (requested(state).fix !== null) view.message.textContent = "Still trying the last fix.";
    // The visitor has already been told. The alarm goes off when telemetry agrees.
    else if (!isFaulted(state)) view.message.textContent = "That is fixed. The satellite is still recovering.";
    else send({ fix });
  };

  const causeFault = (): void => {
    const state = session.read();
    if (hasAlarm(state)) {
      view.message.textContent = isFaulted(state)
        ? "One fault at a time. Fix this one first."
        : "That is fixed. The satellite is still recovering.";
      return;
    }
    view.message.textContent = "A fault is on its way.";
    session.write(requestFault(state));
    if (!reducedMotion.matches) return;
    // Nothing moves by itself here, so fly on until the ground notices the fault.
    session.advance(watch(skipUntil(watch(session.read(), true), hasAlarm), false));
    session.write(skip(session.read(), SYMPTOM_SECONDS));
    session.draw();
  };

  const unload = (): void => {
    const state = session.read();
    if (hasAlarm(state) || canUnload(state)) fly({ unload: true });
    else view.message.textContent = "The wheels are already unloaded.";
  };

  return { fly, repair, causeFault, unload };
};

const createSession = (view: View, reducedMotion: MediaQueryList): Session => {
  let state = load(pickSeed());
  let last: number | null = null;
  let readoutAt = 0;
  let owed = 0;

  // Moves to the next state, and reports what the visitor should know about it.
  const advance = (next: Mission): void => {
    const message = describeChange(state, next);
    if (message !== null) view.message.textContent = message;
    state = next;
  };

  const draw = (): void => {
    drawSpacecraft(view, state);
    drawReadout(view, state, reducedMotion.matches);
  };

  const frame = (now: number): void => {
    if (reducedMotion.matches) {
      last = null;
      // No fault starts by itself without motion to show it.
      advance(skipToSettled(watch(state, false)));
      draw();
      return;
    }
    owed += Math.min(MAX_FRAME_SECONDS, last === null ? 0 : (now - last) / 1000);
    last = now;
    state = watch(state, view.controls.open);
    for (; owed >= STEP; owed -= STEP) advance(step(state));
    drawSpacecraft(view, state);
    if (now - readoutAt >= READOUT_MS) {
      readoutAt = now;
      drawReadout(view, state, false);
    }
    requestAnimationFrame(frame);
  };

  const write = (next: Mission): void => {
    state = next;
  };

  return { read: () => state, write, advance, draw, frame };
};

const start = (view: View): void => {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const session = createSession(view, reducedMotion);
  const actions = createActions(view, reducedMotion, session);

  bindControls(view, reducedMotion, {
    ...actions,
    onMotionChange: () => requestAnimationFrame(session.frame),
    onPagehide: () => store(session.read()),
  });

  if (reducedMotion.matches) session.write(skipToSettled(session.read()));
  session.draw();
  view.craft.dataset["placed"] = "";
  view.controls.hidden = false;
  requestAnimationFrame(session.frame);
};

start(findView());
