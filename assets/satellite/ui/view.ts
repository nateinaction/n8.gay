// Finds the elements that the script draws on and listens to, and checks that the
// page and the script agree on what the buttons mean.
import { FAULTS, ORBITS } from "../mission/index.ts";
import { type Command, type Fix, POINTINGS } from "../protocol/index.ts";
import { READOUT_FIELDS, type Readout } from "./format.ts";

export type View = {
  readonly craft: SVGElement;
  readonly far: Element;
  readonly near: Element;
  readonly rings: Iterable<Element>;
  readonly panel: HTMLElement;
  readonly fields: readonly { readonly element: Element; readonly name: keyof Readout }[];
  readonly controls: HTMLDetailsElement;
  readonly choices: readonly { readonly button: Element; readonly order: Command }[];
  readonly unload: Element;
  readonly fixes: readonly { readonly button: Element; readonly fix: Fix }[];
  readonly fault: Element;
  readonly flightPanel: HTMLElement;
  readonly repairPanel: HTMLElement;
  readonly message: Element;
};

const find = <T extends Element>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`satellite: ${selector} is missing from the page`);
  return element;
};

const oneOf = <T extends string>(names: readonly T[], value: string | undefined): T => {
  const name = names.find((candidate) => candidate === value);
  if (name === undefined) throw new Error(`satellite: the page has an unknown value: ${value}`);
  return name;
};

// The keys and fixes of complete records, which Object.keys widens to strings.
const ORBIT_NAMES = Object.keys(ORBITS) as (keyof typeof ORBITS)[];
const FIXES = Object.values(FAULTS).map(({ fix }) => fix);

const toOrder = ({ dataset, value }: HTMLButtonElement): Command =>
  oneOf(["orbit", "pointing"], dataset["command"]) === "orbit"
    ? { orbit: oneOf(ORBIT_NAMES, value) }
    : { pointing: oneOf(POINTINGS, value) };

export const findView = (): View => ({
  craft: find(".spacecraft"),
  far: find(".orbit__far"),
  near: find(".orbit__near"),
  rings: document.querySelectorAll(".orbit__ring"),
  panel: find(".telemetry"),
  fields: Array.from(document.querySelectorAll<HTMLElement>(".telemetry [data-field]"), (element) => ({
    element,
    name: oneOf(READOUT_FIELDS, element.dataset["field"]),
  })),
  controls: find(".controls"),
  choices: Array.from(document.querySelectorAll<HTMLButtonElement>(".controls [data-command]"), (button) => ({
    button,
    order: toOrder(button),
  })),
  unload: find(".controls__unload"),
  fixes: Array.from(document.querySelectorAll<HTMLElement>(".controls [data-fix]"), (button) => ({
    button,
    fix: oneOf(FIXES, button.dataset["fix"]),
  })),
  fault: find(".controls__fault"),
  flightPanel: find(".controls__panel--flight"),
  repairPanel: find(".controls__panel--repair"),
  message: find(".controls__message"),
});
