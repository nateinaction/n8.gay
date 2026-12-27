// Turns the ground station's numbers into the text of the readout. The keys are
// the data-field names in layouts/partials/satellite.html.
import type { ConsoleView } from "../mission/index.ts";
import type { Status } from "../protocol/index.ts";

const STATUS_TEXT: Readonly<Record<Status, string>> = {
  safeMode: "Safe mode",
  mainBurn: "Main burn",
  slewing: "Slewing",
  unloading: "Unloading",
  nominal: "Nominal",
  coasting: "Coasting",
};

const formatSignalChange = (change: ConsoleView["signalChange"]): string => {
  if (change === "never") return "Never";
  return change === "unknown" ? "Unknown" : `${Math.ceil(change)} s`;
};

export const READOUT_FIELDS = [
  "orbit",
  "altitude",
  "status",
  "jets",
  "error",
  "wheels",
  "signal",
  "nextLabel",
  "next",
] as const;
export type Readout = Readonly<Record<(typeof READOUT_FIELDS)[number], string>>;

export const formatReadout = ({ telemetry, orbitNumber, altitude, locked, signalChange }: ConsoleView): Readout => ({
  orbit: String(orbitNumber),
  altitude: `${altitude.toFixed(2)} radii`,
  status: STATUS_TEXT[telemetry.status],
  jets: telemetry.jetsFiring ? "Firing" : "Off",
  error: `${Math.round(telemetry.pointingError)}°`,
  wheels: `${Math.round(telemetry.wheelLoad * 100)}%`,
  signal: locked ? "Locked" : "Lost",
  nextLabel: locked ? "Signal loss in" : "Signal back in",
  next: formatSignalChange(signalChange),
});
