import { degrees } from "./angles.ts";

export const STEP = 1 / 120;
const TRIM_SECONDS = 1.5;

export type Body = { readonly radius: number; readonly gravity: number };

export type Orbit = {
  readonly radius: number;
  readonly radialSpeed: number;
  readonly momentum: number;
  readonly angle: number;
};

// What is true of the satellite, whatever its computer believes.
export type Motion = Orbit & {
  readonly attitude: number;
  readonly attitudeRate: number;
  // A fraction of the most the wheels can store.
  readonly wheelLoad: number;
};

export const circularMomentum = (body: Body, radius: number): number => Math.sqrt(body.gravity * radius);

export const energy = (body: Body, { radius, radialSpeed, momentum }: Orbit): number =>
  (radialSpeed ** 2 + (momentum / radius) ** 2) / 2 - body.gravity / radius;

export const angularRate = ({ momentum, radius }: Orbit): number => degrees(momentum / radius ** 2);

export type OrbitShape = {
  readonly size: number;
  readonly eccentricity: number;
  readonly closest: number;
};

// The orbit the satellite would follow if the engine stayed off.
export const orbitShape = (body: Body, orbit: Orbit): OrbitShape => {
  const size = orbit.momentum ** 2 / body.gravity;
  const cos = size / orbit.radius - 1;
  const sin = (orbit.radialSpeed * orbit.momentum) / body.gravity;
  return { size, eccentricity: Math.hypot(cos, sin), closest: orbit.angle - degrees(Math.atan2(sin, cos)) };
};

// Holds a circular orbit, and trims out what the burns left over on the way to
// `targetRadius`.
export const stepCircular = <T extends Orbit>(body: Body, orbit: T, targetRadius: number): T => {
  const radius = orbit.radius + ((targetRadius - orbit.radius) * STEP) / TRIM_SECONDS;
  const momentum = circularMomentum(body, radius);
  return { ...orbit, radius, radialSpeed: 0, momentum, angle: orbit.angle + degrees(momentum / radius ** 2) * STEP };
};

// Falls freely, with the engine speeding the satellite up or, below zero, slowing
// it down along its path.
export const stepFree = <T extends Orbit>(body: Body, orbit: T, acceleration: number): T => {
  const { radius, radialSpeed, momentum } = orbit;
  const along = momentum / radius;
  const push = acceleration / Math.hypot(radialSpeed, along);
  const nextSpeed = radialSpeed + (along ** 2 / radius - body.gravity / radius ** 2 + push * radialSpeed) * STEP;
  const nextMomentum = momentum + radius * push * along * STEP;
  const nextRadius = radius + nextSpeed * STEP;
  return {
    ...orbit,
    radius: nextRadius,
    radialSpeed: nextSpeed,
    momentum: nextMomentum,
    angle: orbit.angle + degrees(nextMomentum / nextRadius ** 2) * STEP,
  };
};
