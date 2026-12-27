// Flies the homepage satellite: runs simulation.js against the clock, draws the
// result, and passes on the visitor's commands. layouts/partials/satellite.html
// loads it right after the markup it needs.
import {
  FAULTS, STEP, canUnload, command, hasSignal, initialState, isBurning, isFaulted, isSettled,
  isWaiting, orbitPath, project, requested, restore, startFault, step, telemetry,
} from "./simulation.js";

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
const load = () => {
  try {
    return restore(localStorage.getItem(STORAGE_KEY));
  } catch {
    return initialState();
  }
};
const save = (state) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // See load().
  }
};

const skipToSettled = (state) => {
  let current = state;
  for (let i = 0; i < MAX_SKIP_SECONDS / STEP && !isSettled(current); i += 1) {
    current = step(current);
  }
  return current;
};

const skip = (state, seconds) => {
  let current = state;
  for (let i = 0; i < seconds / STEP; i += 1) current = step(current);
  return current;
};

const pickFault = (previous) => {
  const names = Object.keys(FAULTS).filter((name) => name !== previous);
  return names[Math.floor(Math.random() * names.length)];
};

// What to tell the visitor about the change from one state to the next, if
// anything.
const describeChange = (before, after) => {
  if (!isFaulted(before) && isFaulted(after)) {
    return "Something is wrong. Read the telemetry, watch the satellite, then pick a fix.";
  }
  if (after.fixResult !== before.fixResult && after.fixResult === "worked") {
    const { cause } = FAULTS[before.fault];
    return `Fixed: ${cause}. It took ${Math.round(after.faultSeconds)} s. Faults fixed so far: ${after.recoveries}.`;
  }
  if (after.fixResult !== before.fixResult && after.fixResult === "failed") {
    return `That was not it. Hint: ${FAULTS[after.fault].hint}.`;
  }
  return isWaiting(before) && !isWaiting(after) ? "Signal is back. Command received." : null;
};

const toPath = (points) => `M${points.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z`;

const drawSpacecraft = (view, state) => {
  const { x, y, near } = project(state.radius, state.angle);
  const layer = near ? view.near : view.far;
  if (view.craft.parentNode !== layer) layer.append(view.craft);
  view.craft.setAttribute("transform", `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${state.attitude.toFixed(1)})`);
  view.craft.dataset.engine = isBurning(state) ? "on" : "off";
  view.craft.dataset.jets = state.fault === "stuckJet" ? "stuck" : { "-1": "left", 0: "off", 1: "right" }[state.jets];
  const shape = toPath(orbitPath(state));
  for (const ring of view.rings) {
    if (ring.getAttribute("d") !== shape) ring.setAttribute("d", shape);
  }
};

// The fixes take the place of the flight commands during a fault. Keyboard focus
// follows, or it would be lost with the button that had it.
const showPanel = (view, faulted) => {
  const [shown, hidden] = faulted ? [view.repairPanel, view.flightPanel] : [view.flightPanel, view.repairPanel];
  if (!shown.inert) return;
  const hadFocus = hidden.contains(document.activeElement);
  shown.inert = false;
  hidden.inert = true;
  if (hadFocus) shown.focus();
};

const drawReadout = (view, state, paused) => {
  const values = { ...telemetry(state), ...(paused && !isFaulted(state) ? { next: "Paused" } : {}) };
  for (const field of view.fields) field.textContent = values[field.dataset.field];
  view.panel.dataset.signal = values.signal;
  showPanel(view, isFaulted(state));
  const wanted = requested(state);
  for (const button of view.choices) {
    button.setAttribute("aria-pressed", String(wanted[button.dataset.command] === button.value));
  }
};

const start = (view) => {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let state = load();
  let last = null;
  let readoutAt = 0;
  let owed = 0;
  // Seconds until the next fault. Null until the visitor sends a command, so
  // nobody who just came to read sees a broken satellite.
  let calm = null;
  let lastFault = null;

  const scheduleFault = () => {
    calm = CALM_SECONDS.least + Math.random() * CALM_SECONDS.spread;
  };

  // Moves to the next state, and reports what the visitor should know about it.
  const advance = (next) => {
    const message = describeChange(state, next);
    if (message) view.message.textContent = message;
    if (isFaulted(state) && !isFaulted(next)) scheduleFault();
    state = next;
  };

  const tryFault = () => {
    const fault = pickFault(lastFault);
    const next = startFault(state, fault);
    if (next === state) return;
    lastFault = fault;
    calm = null;
    advance(next);
  };

  const draw = () => {
    drawSpacecraft(view, state);
    drawReadout(view, state, reducedMotion.matches);
  };

  const frame = (now) => {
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

  const send = (order) => {
    view.message.textContent = hasSignal(state) || reducedMotion.matches
      ? "Command received."
      : "No signal. The command will go out when the satellite is back in view.";
    state = command(state, order);
    if (reducedMotion.matches) advance(skipToSettled(state));
    draw();
  };
  const fly = (order) => {
    if (isFaulted(state)) {
      view.message.textContent = "The satellite is not taking orders. Fix the fault first.";
      return;
    }
    if (calm === null) scheduleFault();
    send(order);
  };
  const repair = (fix) => {
    if (!isFaulted(state)) view.message.textContent = "Nothing is broken right now.";
    else if (requested(state).fix !== "none") view.message.textContent = "Still trying the last fix.";
    else send({ fix, fixResult: "none" });
  };
  const causeFault = () => {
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
  for (const button of view.choices) {
    button.addEventListener("click", () => fly({ [button.dataset.command]: button.value }));
  }
  for (const button of view.fixes) {
    button.addEventListener("click", () => repair(button.dataset.fix));
  }
  view.fault.addEventListener("click", causeFault);
  view.unload.addEventListener("click", () => {
    if (isFaulted(state) || canUnload(state)) fly({ unload: true });
    else view.message.textContent = "The wheels are already unloaded.";
  });
  reducedMotion.addEventListener("change", () => requestAnimationFrame(frame));
  addEventListener("pagehide", () => save(state));

  if (reducedMotion.matches) state = skipToSettled(state);
  draw();
  view.craft.dataset.placed = "";
  view.controls.hidden = false;
  requestAnimationFrame(frame);
};

const find = (selector) => {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`satellite: ${selector} is missing from the page`);
  return element;
};

start({
  craft: find(".spacecraft"),
  far: find(".orbit__far"),
  near: find(".orbit__near"),
  rings: document.querySelectorAll(".orbit__ring"),
  panel: find(".telemetry"),
  fields: document.querySelectorAll(".telemetry [data-field]"),
  controls: find(".controls"),
  choices: document.querySelectorAll(".controls [data-command]"),
  unload: find(".controls__unload"),
  fixes: document.querySelectorAll(".controls [data-fix]"),
  fault: find(".controls__fault"),
  flightPanel: find(".controls__panel--flight"),
  repairPanel: find(".controls__panel--repair"),
  message: find(".controls__message"),
});
