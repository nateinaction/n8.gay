// Finds the elements that the script draws on and listens to, and checks that the
// page and the script agree on what the buttons mean.
import { FAULTS } from "../mission/index.ts";
import { type Command, type Fix, ORBIT_NAMES, POINTINGS } from "../protocol/index.ts";
import { READOUT_FIELDS, type Readout } from "./format.ts";

export type View = {
  readonly craft: HTMLElement | SVGElement;
  readonly far: Element;
  readonly near: Element;
  readonly rings: Iterable<Element>;
  readonly panel: HTMLElement | SVGElement;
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

const isDomElement = (value: Element): value is HTMLElement | SVGElement => "dataset" in value;
const isPanel = (value: Element): value is HTMLElement => "inert" in value && "focus" in value;
const isDetails = (value: Element): value is HTMLDetailsElement => "open" in value && "hidden" in value;
const isButton = (value: Element): value is HTMLButtonElement => "dataset" in value && "value" in value;

const find = (selector: string): Element => {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`satellite: ${selector} is missing from the page`);
  return element;
};

const findAs = <T extends Element>(selector: string, check: (value: Element) => value is T): T => {
  const element = find(selector);
  if (!check(element)) throw new Error(`satellite: ${selector} has an unexpected element type`);
  return element;
};

const findAllAs = <T extends Element>(selector: string, check: (value: Element) => value is T): T[] =>
  Array.from(document.querySelectorAll(selector), (element) => {
    if (!check(element)) throw new Error(`satellite: ${selector} has an unexpected element type`);
    return element;
  });

const oneOf = <T extends string>(names: readonly T[], value: string | undefined): T => {
  const name = names.find((candidate) => candidate === value);
  if (name === undefined) throw new Error(`satellite: the page has an unknown value: ${value}`);
  return name;
};

const FIXES = Object.values(FAULTS).map(({ fix }) => fix);

const toOrder = ({ dataset, value }: HTMLButtonElement): Command =>
  oneOf(["orbit", "pointing"], dataset["command"]) === "orbit"
    ? { orbit: oneOf(ORBIT_NAMES, value) }
    : { pointing: oneOf(POINTINGS, value) };

export const findView = (): View => ({
  craft: findAs(".spacecraft", isDomElement),
  far: find(".orbit__far"),
  near: find(".orbit__near"),
  rings: document.querySelectorAll(".orbit__ring"),
  panel: findAs(".telemetry", isDomElement),
  fields: findAllAs(".telemetry [data-field]", isDomElement).map((element) => ({
    element,
    name: oneOf(READOUT_FIELDS, element.dataset["field"]),
  })),
  controls: findAs(".controls", isDetails),
  choices: findAllAs(".controls [data-command]", isButton).map((button) => ({
    button,
    order: toOrder(button),
  })),
  unload: find(".controls__unload"),
  fixes: findAllAs(".controls [data-fix]", isDomElement).map((button) => ({
    button,
    fix: oneOf(FIXES, button.dataset["fix"]),
  })),
  fault: find(".controls__fault"),
  flightPanel: findAs(".controls__panel--flight", isPanel),
  repairPanel: findAs(".controls__panel--repair", isPanel),
  message: find(".controls__message"),
});
