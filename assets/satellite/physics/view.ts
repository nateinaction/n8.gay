import { radians } from "./angles.ts";
import { type Body, type Orbit, orbitShape } from "./orbit.ts";

// Where the orbit is seen from: almost edge-on, so a circle looks like an ellipse.
// The ground station looks from here too, which is what hides the satellite.
export type Observer = { readonly tilt: number; readonly roll: number };
export type World = { readonly planet: Body; readonly observer: Observer };

export type Point = { readonly x: number; readonly y: number };
// `near` is the half of the orbit in front of the planet.
export type Position = Point & { readonly near: boolean };

// Turns a point or direction in the orbit plane into the observer's axes.
const toView = ({ tilt, roll }: Observer, across: number, away: number): Point => {
  const y = away * tilt;
  const angle = radians(roll);
  return {
    x: across * Math.cos(angle) - y * Math.sin(angle),
    y: across * Math.sin(angle) + y * Math.cos(angle),
  };
};

// Position relative to the planet's center.
export const project = (observer: Observer, radius: number, angle: number): Position => {
  const away = radius * Math.sin(radians(angle));
  return { ...toView(observer, radius * Math.cos(radians(angle)), away), near: away >= 0 };
};

export const isHidden = ({ planet, observer }: World, radius: number, angle: number): boolean => {
  const { x, y, near } = project(observer, radius, angle);
  return !near && Math.hypot(x, y) < planet.radius;
};

export const velocityInView = (observer: Observer, { radius, radialSpeed, momentum, angle }: Orbit): Point => {
  const along = momentum / radius;
  const [cos, sin] = [Math.cos(radians(angle)), Math.sin(radians(angle))];
  return toView(observer, radialSpeed * cos - along * sin, radialSpeed * sin + along * cos);
};

export const orbitPath = ({ planet, observer }: World, orbit: Orbit, points = 90): Point[] => {
  const { size, eccentricity, closest } = orbitShape(planet, orbit);
  return Array.from({ length: points }, (_, i) => {
    const angle = (i * 360) / points;
    return project(observer, size / (1 + eccentricity * Math.cos(radians(angle - closest))), angle);
  });
};
