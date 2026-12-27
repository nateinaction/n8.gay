export const radians = (degrees: number): number => (degrees * Math.PI) / 180;
export const degrees = (angle: number): number => (angle * 180) / Math.PI;

// To the nearest turn, from -180 to 180 degrees.
export const wrap = (angle: number): number => angle - 360 * Math.round(angle / 360);
