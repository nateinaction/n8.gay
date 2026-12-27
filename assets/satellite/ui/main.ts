// Flies the homepage satellite: runs the mission against the clock, draws the
// result, and passes on the visitor's commands. layouts/partials/satellite.html
// loads it right after the markup it needs.
import {
  type Fault, type Mission, type SceneView, FAULTS, STEP, canUnload, command, consoleView, hasSignal,
  initialState, isFaulted, isSettled, isWaiting, requested, restore, save, sceneView, startFault, step,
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
// How long flight stays trouble-free after a command or a repair: at least the
// first number, plus up to the second.
const CALM_SECONDS = { least: 50, spread: 50 };

// Storage throws when the visitor blocks site data. The satellite then just
// starts from the beginning, so there is nothing to report.
const load = (): Mission => {
  try {
    return restore(localStorage.getItem(STORAGE_KEY));
  } catch {
    return initialState();
  }
};
const store = (state: Mission): void => {
  try {
    localStorage.setItem(STORAGE_KEY, save(state));
  } catch {
    // See load().
  }
};

const skipToSettled = (state: Mission): Mission => {
  let current = state;
  for (let i = 0; i < MAX_SKIP_SECONDS / STEP && !isSettled(current); i += 1) {
    current = step(current);
  }
  return current;
};

const skip = (state: Mission, seconds: number): Mission => {
  let current = state;
  for (let i = 0; i < seconds / STEP; i += 1) current = step(current);
  return current;
};

const FAULT_NAMES = Object.keys(FAULTS) as Fault[]; // The keys of a complete Record<Fault, ...>.

const pickFault = (previous: Fault | null): Fault => {
  const names = FAULT_NAMES.filter((name) => name !== previous);
  const picked = names[Math.floor(Math.random() * names.length)];
  if (picked === undefined) throw new Error("satellite: there is no fault to pick");
  return picked;
};

// What to tell the visitor about the change from one state to the next, if
// anything.
const describeChange = (before: Mission, after: Mission): string | null => {
  const [was, now] = [before.trouble, after.trouble];
  if (was.fault === null && now.fault !== null) {
    return "Something is wrong. Read the telemetry, watch the satellite, then pick a fix.";
  }
  if (was.fault !== null && now.fixResult !== was.fixResult && now.fixResult === "worked") {
    const { cause } = FAULTS[was.fault];
    return `Fixed: ${cause}. It took ${Math.round(now.faultSeconds)} s. Faults fixed so far: ${now.recoveries}.`;
  }
  if (now.fault !== null && now.fixResult !== was.fixResult && now.fixResult === "failed") {
    return `That was not it. Hint: ${FAULTS[now.fault].hint}.`;
  }
  return isWaiting(before) && !isWaiting(after) ? "Signal is back. Command received." : null;
};

const JET_NAMES = { "-1": "left", 0: "off", 1: "right", stuck: "stuck" } as const;

const toPath = (points: SceneView["ring"]): string => `M${points.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z`;

const drawSpacecraft = (view: View, state: Mission): void => {
  const scene = sceneView(state);
  const { x, y, near } = scene.position;
  const layer = near ? view.near : view.far;
  if (view.craft.parentNode !== layer) layer.append(view.craft);
  view.craft.setAttribute("transform", `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${scene.attitude.toFixed(1)})`);
  view.craft.dataset["engine"] = scene.engineOn ? "on" : "off";
  view.craft.dataset["jets"] = JET_NAMES[scene.jets];
  const shape = toPath(scene.ring);
  for (const ring of view.rings) {
    if (ring.getAttribute("d") !== shape) ring.setAttribute("d", shape);
  }
};

// The fixes take the place of the flight commands during a fault. Keyboard focus
// follows, or it would be lost with the button that had it.
const showPanel = (view: View, faulted: boolean): void => {
  const [shown, hidden] = faulted ? [view.repairPanel, view.flightPanel] : [view.flightPanel, view.repairPanel];
  if (!shown.inert) return;
  const hadFocus = hidden.contains(document.activeElement);
  shown.inert = false;
  hidden.inert = true;
  if (hadFocus) shown.focus();
};

const drawReadout = (view: View, state: Mission, paused: boolean): void => {
  const readout = formatReadout(consoleView(state));
  const values = paused && !isFaulted(state) ? { ...readout, next: "Paused" } : readout;
  for (const { element, name } of view.fields) element.textContent = values[name];
  view.panel.dataset["signal"] = values.signal;
  showPanel(view, isFaulted(state));
  const wanted = requested(state);
  for (const { button, order } of view.choices) {
    const chosen = order.orbit === undefined ? order.pointing === wanted.pointing : order.orbit === wanted.orbit;
    button.setAttribute("aria-pressed", String(chosen));
  }
};

const start = (view: View): void => {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let state = load();
  let last: number | null = null;
  let readoutAt = 0;
  let owed = 0;
  // Seconds until the next fault. Null until the visitor sends a command, so
  // nobody who just came to read sees a broken satellite.
  let calm: number | null = null;
  let lastFault: Fault | null = null;

  const scheduleFault = (): void => {
    calm = CALM_SECONDS.least + Math.random() * CALM_SECONDS.spread;
  };

  // Moves to the next state, and reports what the visitor should know about it.
  const advance = (next: Mission): void => {
    const message = describeChange(state, next);
    if (message) view.message.textContent = message;
    if (isFaulted(state) && !isFaulted(next)) scheduleFault();
    state = next;
  };

  const tryFault = (): void => {
    const fault = pickFault(lastFault);
    const next = startFault(state, fault);
    if (next === state) return;
    lastFault = fault;
    calm = null;
    advance(next);
  };

  const draw = (): void => {
    drawSpacecraft(view, state);
    drawReadout(view, state, reducedMotion.matches);
  };

  const frame = (now: number): void => {
    if (reducedMotion.matches) {
      last = null;
      state = skipToSettled(state);
      draw();
      return;
    }
    const passed = Math.min(MAX_FRAME_SECONDS, last === null ? 0 : (now - last) / 1000);
    owed += passed;
    last = now;
    for (; owed >= STEP; owed -= STEP) advance(step(state));
    if (calm !== null && view.controls.open) {
      calm -= passed;
      if (calm <= 0) tryFault();
    }
    drawSpacecraft(view, state);
    if (now - readoutAt >= READOUT_MS) {
      readoutAt = now;
      drawReadout(view, state, false);
    }
    requestAnimationFrame(frame);
  };

  const send = (order: Command): void => {
    view.message.textContent = hasSignal(state) || reducedMotion.matches
      ? "Command received."
      : "No signal. The command will go out when the satellite is back in view.";
    state = command(state, order);
    if (reducedMotion.matches) advance(skipToSettled(state));
    draw();
  };
  const fly = (order: Command): void => {
    if (isFaulted(state)) {
      view.message.textContent = "The satellite is not taking orders. Fix the fault first.";
      return;
    }
    if (calm === null) scheduleFault();
    send(order);
  };
  const repair = (fix: NonNullable<Command["fix"]>): void => {
    if (!isFaulted(state)) view.message.textContent = "Nothing is broken right now.";
    else if (requested(state).fix !== null) view.message.textContent = "Still trying the last fix.";
    else send({ fix });
  };
  const causeFault = (): void => {
    if (isFaulted(state)) {
      view.message.textContent = "One fault at a time. Fix this one first.";
      return;
    }
    view.message.textContent = "A fault is on its way.";
    calm = 0;
    if (!reducedMotion.matches) return;
    // Nothing moves by itself here, so fly on to where a fault can start.
    for (let i = 0; i < MAX_SKIP_SECONDS / STEP && !(isSettled(state) && hasSignal(state)); i += 1) {
      state = step(state);
    }
    tryFault();
    state = skip(state, SYMPTOM_SECONDS);
    draw();
  };
  for (const { button, order } of view.choices) button.addEventListener("click", () => fly(order));
  for (const { button, fix } of view.fixes) button.addEventListener("click", () => repair(fix));
  view.fault.addEventListener("click", causeFault);
  view.unload.addEventListener("click", () => {
    if (isFaulted(state) || canUnload(state)) fly({ unload: true });
    else view.message.textContent = "The wheels are already unloaded.";
  });
  reducedMotion.addEventListener("change", () => requestAnimationFrame(frame));
  addEventListener("pagehide", () => store(state));

  if (reducedMotion.matches) state = skipToSettled(state);
  draw();
  view.craft.dataset["placed"] = "";
  view.controls.hidden = false;
  requestAnimationFrame(frame);
};

start(findView());
