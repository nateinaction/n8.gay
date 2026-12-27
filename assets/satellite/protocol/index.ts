// The messages that pass between the ground and the satellite. Plain JSON data,
// and no imports: every other module may depend on this one.

export const ORBIT_NAMES = ["low", "middle", "high"] as const;
export type OrbitName = (typeof ORBIT_NAMES)[number];
export const POINTINGS = ["sun", "planet", "travel"] as const;
export type Pointing = (typeof POINTINGS)[number];
export type Fix = "closeValves" | "restartWheels" | "reboot" | "switchRadio";

// Any number of orders at once. A later one replaces an earlier one of its kind.
export type Command = {
  readonly orbit?: OrbitName;
  readonly pointing?: Pointing;
  readonly unload?: true;
  readonly fix?: Fix;
};

export type Status = "safeMode" | "mainBurn" | "slewing" | "unloading" | "nominal" | "coasting";

// One frame of readings. It carries the orbit, so that the ground can work out
// for itself where the satellite is going.
export type Telemetry = {
  // Goes up by one with every frame, so that a repeated one shows.
  readonly frameNumber: number;
  // The radius the satellite is flying to, or staying at.
  readonly targetRadius: number;
  readonly radius: number;
  readonly radialSpeed: number;
  readonly momentum: number;
  readonly angle: number;
  readonly status: Status;
  readonly jetsFiring: boolean;
  readonly pointingError: number;
  readonly wheelLoad: number;
};
