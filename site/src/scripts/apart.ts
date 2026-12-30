// Takes the window apart while the visitor scrolls. Without this file, or for people who want less motion,
// the drawing just shows the parts where they end up. `drawing/figures.ts` says where each one starts.

import { DX, DY, type Part, PIN } from "../drawing/paper";

type Range = [from: number, to: number];

/** On a wide screen, the drawing stays in place until it is apart. `style.css` has the same condition. */
const WIDE = "(min-width: 1241px) and (min-height: 600px)";
const isWide = matchMedia(WIDE);
const isCalm = matchMedia("(prefers-reduced-motion: reduce)");

/** When each part moves on a wide screen, from 0 (still assembled) to 1. */
const TIMES: Record<Part, Range> = {
  plug: [0.04, 0.2],
  issue: [0.16, 0.6],
  list: [0.22, 0.62],
  sidebar: [0.28, 0.64],
  footer: [0.16, 0.6],
  store: [0.3, 0.7],
  search: [0.36, 0.76],
  calendar: [0.66, 0.8],
};
const CAMERA: Range = [0.1, 0.72];
/** The calendar is not there before someone opens it. */
const OPENS: Range = [0.61, 0.65];
/** They appear one after the other, as soon as nothing moves any more. */
const NUMBERS: Range = [0.8, 0.9];
/** On a narrow screen, a number appears once these parts are in place: its own, and the one that covers it. */
const NEEDS: Record<number, Part[]> = {
  1: ["sidebar", "search"],
  2: ["list", "issue"],
  3: ["list", "issue"],
  4: ["list", "issue"],
  5: ["issue", "calendar"],
  6: ["issue", "calendar"],
  7: ["issue", "calendar"],
  8: ["search", "list"],
  9: ["calendar"],
  10: ["footer", "calendar"],
  11: ["footer", "calendar"],
  14: ["plug", "search"],
};

const figure = document.getElementById("drawing")!;
const track = document.getElementById("track")!;

const within = (value: number, [from, to]: Range) =>
  Math.max(0, Math.min((value - from) / (to - from), 1));
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
const numbersIn = (text: string) => text.match(/-?[\d.]+/g)!.map(Number);
const round = (value: number) => Math.round(value * 100) / 100;

/** A line with the numbers that it had at first. */
type Line = { path: SVGPathElement; d: number[] };
type Label = { label: SVGElement; id: number };

/** Everything in a drawing that moves. */
type Drawing = {
  svg: SVGSVGElement;
  parts: Map<Part, { group: SVGGElement; from: number[] }>;
  lines: Line[];
  cords: Line[];
  pins: Line[];
  labels: Label[];
};

function read(selector: string): Drawing {
  const svg = figure.querySelector<SVGSVGElement>(selector)!;
  const linesOf = (lines: string) =>
    [...svg.querySelectorAll<SVGPathElement>(lines)].map((path) => ({
      path,
      d: numbersIn(path.getAttribute("d")!),
    }));
  return {
    svg,
    parts: new Map(
      [...svg.querySelectorAll<SVGGElement>("[data-move]")].map((group) => [
        group.dataset.move as Part,
        { group, from: numbersIn(group.dataset.from!) },
      ]),
    ),
    lines: linesOf(".dash[data-follows]"),
    cords: linesOf("[data-cord]"),
    pins: linesOf(".pin"),
    labels: [...svg.querySelectorAll<SVGElement>("[data-num], [data-lead]")].map((label) => ({
      label,
      id: Number(label.dataset.num ?? label.dataset.lead),
    })),
  };
}

/** A number can be used as soon as it is there. */
function fade(label: SVGElement, opacity: number) {
  label.style.opacity = String(opacity);
  label.style.pointerEvents = opacity < 1 ? "none" : "";
}

/** Draws every part at its own progress, from 0 to 1. */
function draw({ parts, lines, cords, pins }: Drawing, progressOf: (id: Part) => number) {
  const offsets = new Map<Part, number[]>();
  for (const [id, { group, from }] of parts) {
    const left = 1 - progressOf(id);
    const offset = from.map((value) => round(value * left));
    offsets.set(id, offset);
    group.setAttribute("transform", `translate(${offset.join(" ")})`);
  }
  for (const { path, d } of lines) {
    const [x, y] = offsets.get(path.dataset.follows as Part)!;
    let line = "";
    for (let i = 0; i < d.length; i += 4)
      line += `M${d[i]} ${d[i + 1]}L${round(d[i + 2] + x)} ${round(d[i + 3] + y)}`;
    path.setAttribute("d", line);
  }

  // The cord stays connected to the store on one end and to the plug on the other.
  const [storeX, storeY] = offsets.get("store") ?? [0, 0];
  const [plugX, plugY] = offsets.get("plug")!;
  for (const { path, d } of cords) {
    const last = d.length - 4;
    const moved = d.map((value, i) => {
      if (i < 4) return value + (i % 2 ? storeY : storeX);
      return i < last ? value : value + (i % 2 ? plugY : plugX);
    });
    const pairs = [];
    for (let i = 0; i < moved.length; i += 2)
      pairs.push(`${round(moved[i])} ${round(moved[i + 1])}`);
    const [start, a, b, c, ...rest] = pairs;
    let line = `M${start}C${a} ${b} ${c}`;
    for (let i = 0; i < rest.length; i += 2) line += `S${rest[i]} ${rest[i + 1]}`;
    path.setAttribute("d", line);
  }
  // What is in the socket cannot be seen.
  const pulled = Math.hypot(...parts.get("plug")!.from) - Math.hypot(plugX, plugY);
  const hidden = Math.max(0, Math.min(PIN + 1 - pulled, PIN));
  for (const { path, d } of pins) {
    let line = "";
    for (let i = 0; i < d.length; i += 4) {
      line += `M${round(d[i] + DX * hidden)} ${round(d[i + 1] + DY * hidden)}L${d[i + 2]} ${d[i + 3]}`;
    }
    path.setAttribute("d", line);
  }
}

const wide = read(".wide");
const tall = read(".tall");
/** Where each part of the tall drawing starts, from above. */
let tops = new Map<Part, number>();
const camera = wide.svg.querySelector("[data-camera]")!;

/** At first, the window is in the middle and closer, as on the cover. */
function moveCamera(t: number) {
  const left = 1 - t;
  const scale = 1 + 0.2 * left;
  const [x, y] = [579, 516];
  camera.setAttribute(
    "transform",
    `translate(${round(x + 181 * left)} ${round(y - 16 * left)}) scale(${round(scale * 100) / 100}) translate(${-x} ${-y})`,
  );
}

/** With the line that leads to it. */
const calendar = wide.svg.querySelectorAll<SVGElement>(
  "[data-move=calendar], [data-follows=calendar]",
);

function drawWide(progress: number) {
  draw(wide, (id) => ease(within(progress, TIMES[id])));
  moveCamera(ease(within(progress, CAMERA)));
  const openness = within(progress, OPENS);
  for (const element of calendar) element.style.opacity = String(openness);
  const step = (NUMBERS[1] - NUMBERS[0]) / 14;
  for (const { label, id } of wide.labels) {
    const start = NUMBERS[0] + (id - 1) * step;
    fade(label, within(progress, [start, start + 0.03]));
  }
  const wasMoving = figure.classList.contains("moving");
  const isMoving = progress < NUMBERS[0];
  figure.classList.toggle("moving", isMoving);
  if (wasMoving && !isMoving) figure.dispatchEvent(new Event("settled"));
}

/** On a narrow screen, every part leaves the one above it when it comes into view. */
function drawTall() {
  const { top, width } = tall.svg.getBoundingClientRect();
  const scale = width / tall.svg.viewBox.baseVal.width;
  const range: Range = [innerHeight * 0.96, innerHeight * 0.5];
  const progressOf = (id: Part) => ease(within(top + tops.get(id)! * scale, range));
  draw(tall, progressOf);
  for (const { label, id } of tall.labels) {
    const least = Math.min(1, ...(NEEDS[id] ?? []).map(progressOf));
    fade(label, within(least, [0.8, 1]));
  }
}

/** What is on the screen, which follows the scrolling a little later. */
let shown: number | undefined;
let frame: number | undefined;

function update() {
  frame = undefined;
  if (isCalm.matches) return;
  if (!isWide.matches) {
    drawTall();
    return;
  }
  const { top, height } = track.getBoundingClientRect();
  const stage = track.firstElementChild as HTMLElement;
  const progress = within(parseFloat(getComputedStyle(stage).top) - top, [
    0,
    (height - stage.offsetHeight) * 0.92,
  ]);
  shown ??= progress;
  // A mouse wheel jumps, the parts should not.
  shown = Math.abs(progress - shown) < 0.0005 ? progress : shown + (progress - shown) * 0.2;
  drawWide(shown);
  if (shown !== progress) request();
}

function request() {
  frame ??= requestAnimationFrame(update);
}

/** The screen or the wish for less motion is different now. */
function start() {
  shown = undefined;
  draw(wide, () => 1);
  draw(tall, () => 1);
  moveCamera(1);
  figure.classList.remove("moving");
  for (const { label } of [...wide.labels, ...tall.labels]) fade(label, 1);
  for (const element of calendar) element.style.opacity = "";
  if (!isWide.matches) {
    tops = new Map([...tall.parts].map(([id, { group }]) => [id, group.getBBox().y]));
  }
  request();
}

for (const query of [isWide, isCalm]) query.addEventListener("change", start);
addEventListener("scroll", request, { passive: true });
addEventListener("resize", request);
start();

// Whoever moves through the numbers with the keyboard wants to see them.
figure.addEventListener("focusin", ({ target }) => {
  const number = (target as Element).closest<SVGElement>("[data-num]");
  if (!isWide.matches || !number || number.style.opacity === "1") return;
  const { bottom } = track.getBoundingClientRect();
  scrollBy({ top: bottom - innerHeight, behavior: "instant" });
});
