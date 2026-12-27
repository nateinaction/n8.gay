// The ground station: commands waiting to go out, and what the telemetry says
// about when the satellite will be in view.
import { type World, angularRate, isHidden } from "../physics/index.ts";
import type { Command, Telemetry } from "../protocol/index.ts";

export type Ground = { readonly pending: Command };

export const initialGround = (): Ground => ({ pending: {} });

export const queue = ({ pending }: Ground, order: Command): Ground => ({ pending: { ...pending, ...order } });

export const isWaiting = ({ pending }: Ground): boolean => Object.keys(pending).length > 0;

// Seconds until the satellite goes behind the planet or comes back, or null if it
// never does either.
export const secondsToSignalChange = (world: World, frame: Telemetry): number | null => {
  const hidden = isHidden(world, frame.radius, frame.angle);
  for (let ahead = 1; ahead <= 360; ahead += 1) {
    if (isHidden(world, frame.radius, frame.angle + ahead) !== hidden) return ahead / angularRate(frame);
  }
  return null;
};
