// Flies the homepage satellite: runs simulation.js against the clock, draws the
// result, and passes on the visitor's commands. layouts/partials/satellite.html
// loads it right after the markup it needs.
import {
  STEP, canUnload, command, hasSignal, initialState, isBurning, isSettled, isWaiting,
  orbitPath, project, requested, restore, step, telemetry,
} from "./simulation.js";

const STORAGE_KEY = "satellite";
const READOUT_MS = 100;
// A tab in the background gets no frames. Pick up where it paused.
const MAX_FRAME_SECONDS = 0.1;
// Longer than any orbit change, including the wait for a signal.
const MAX_SKIP_SECONDS = 180;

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

const toPath = (points) => `M${points.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z`;

const drawSpacecraft = (view, state) => {
  const { x, y, near } = project(state.radius, state.angle);
  const layer = near ? view.near : view.far;
  if (view.craft.parentNode !== layer) layer.append(view.craft);
  view.craft.setAttribute("transform", `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${state.attitude.toFixed(1)})`);
  view.craft.dataset.engine = isBurning(state) ? "on" : "off";
  view.craft.dataset.jets = { "-1": "left", 0: "off", 1: "right" }[state.jets];
  const shape = toPath(orbitPath(state));
  for (const ring of view.rings) {
    if (ring.getAttribute("d") !== shape) ring.setAttribute("d", shape);
  }
};

const drawReadout = (view, state, paused) => {
  const values = { ...telemetry(state), ...(paused ? { next: "Paused" } : {}) };
  for (const field of view.fields) field.textContent = values[field.dataset.field];
  view.panel.dataset.signal = values.signal;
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
    owed += Math.min(MAX_FRAME_SECONDS, last === null ? 0 : (now - last) / 1000);
    last = now;
    const waiting = isWaiting(state);
    for (; owed >= STEP; owed -= STEP) state = step(state);
    if (waiting && !isWaiting(state)) view.message.textContent = "Signal is back. Command received.";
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
    if (reducedMotion.matches) state = skipToSettled(state);
    draw();
  };
  for (const button of view.choices) {
    button.addEventListener("click", () => send({ [button.dataset.command]: button.value }));
  }
  view.unload.addEventListener("click", () => {
    if (canUnload(state)) send({ unload: true });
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
  message: find(".controls__message"),
});
