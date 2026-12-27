// A whole flight: satellite, ground station, and what goes wrong between them.
// Pure: every function takes a state and returns values or a new state. ui/ owns
// the clock, the page and storage.
export { STEP } from "../physics/index.ts";
export { FAULT_NAMES, type Fault, ORBITS } from "../satellite/index.ts";
export {
  FAULTS,
  canUnload,
  command,
  hasAlarm,
  hasSignal,
  isFaulted,
  isSettled,
  isSettledOnConsole,
  isWaiting,
  requestFault,
  startFault,
  step,
  watch,
} from "./flight.ts";
export { restore, save } from "./save.ts";
export { type Mission, initialState } from "./state.ts";
export { type ConsoleView, type SceneView, consoleView, requested, sceneView } from "./views.ts";
