// Takes the window apart while the visitor scrolls. Without this file, or for people who want less motion,
// the drawing just shows the parts where they end up. `drawing/build.mjs` says where each one starts.

/** On a wide screen, the drawing stays in place until it is apart. `style.css` has the same condition. */
const WIDE = "(min-width: 1241px) and (min-height: 600px)";
const isWide = matchMedia(WIDE);
const isCalm = matchMedia("(prefers-reduced-motion: reduce)");

/** When each part moves on a wide screen, from 0 (still assembled) to 1. */
const TIMES = {
  plug: [0.04, 0.2],
  issue: [0.16, 0.6],
  list: [0.22, 0.62],
  sidebar: [0.28, 0.64],
  footer: [0.16, 0.6],
  store: [0.3, 0.7],
  search: [0.36, 0.76],
  calendar: [0.66, 0.8],
};
const CAMERA = [0.1, 0.72];
/** The calendar is not there before someone opens it. */
const OPENS = [0.61, 0.65];
/** They appear one after the other, as soon as nothing moves any more. */
const NUMBERS = [0.8, 0.9];
/** On a narrow screen, a number appears once these parts are in place: its own, and the one that covers it. */
const NEEDS = {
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

/** The way out of the socket, as in `build.mjs`. */
const OUT = [0.955, 0.225];
const PIN = 18;

const figure = document.getElementById("drawing");
const track = document.getElementById("track");

const within = (value, [from, to]) => Math.max(0, Math.min((value - from) / (to - from), 1));
const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
const numbersIn = (text) => text.match(/-?[\d.]+/g).map(Number);
const round = (value) => Math.round(value * 100) / 100;

/** Everything in a drawing that moves. */
function read(svg) {
  const all = (selector) => [...svg.querySelectorAll(selector)];
  const pathsOf = (selector) =>
    all(selector).map((path) => ({ path, d: numbersIn(path.getAttribute("d")) }));
  return {
    svg,
    camera: svg.querySelector("[data-camera]"),
    parts: Object.fromEntries(
      all("[data-move]").map((group) => [
        group.dataset.move,
        { group, from: numbersIn(group.dataset.from) },
      ]),
    ),
    lines: pathsOf(".dash[data-follows]"),
    cords: pathsOf("[data-cord]"),
    pins: pathsOf(".pin"),
    labels: all("[data-num], [data-lead]").map((label) => ({
      label,
      id: Number(label.dataset.num ?? label.dataset.lead),
    })),
  };
}

/** A number can be used as soon as it is there. */
function fade(label, opacity) {
  label.style.opacity = opacity;
  label.style.pointerEvents = opacity < 1 ? "none" : "";
}

/** Draws every part at its own progress, from 0 to 1. */
function draw({ parts, lines, cords, pins }, progressOf) {
  const offsets = {};
  for (const [id, { group, from }] of Object.entries(parts)) {
    const left = 1 - progressOf(id);
    offsets[id] = from.map((value) => round(value * left));
    group.setAttribute("transform", `translate(${offsets[id].join(" ")})`);
  }
  for (const { path, d } of lines) {
    const [x, y] = offsets[path.dataset.follows];
    let line = "";
    for (let i = 0; i < d.length; i += 4)
      line += `M${d[i]} ${d[i + 1]}L${round(d[i + 2] + x)} ${round(d[i + 3] + y)}`;
    path.setAttribute("d", line);
  }

  // The cord stays connected to the store on one end and to the plug on the other.
  const [storeX, storeY] = offsets.store ?? [0, 0];
  const [plugX, plugY] = offsets.plug;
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
  const pulled = Math.hypot(...parts.plug.from) - Math.hypot(plugX, plugY);
  const hidden = Math.max(0, Math.min(PIN + 1 - pulled, PIN));
  for (const { path, d } of pins) {
    let line = "";
    for (let i = 0; i < d.length; i += 4) {
      line += `M${round(d[i] + OUT[0] * hidden)} ${round(d[i + 1] + OUT[1] * hidden)}L${d[i + 2]} ${d[i + 3]}`;
    }
    path.setAttribute("d", line);
  }
}

/** At first, the window is in the middle and closer, as on the cover. */
function moveCamera(camera, t) {
  const left = 1 - t;
  const scale = 1 + 0.2 * left;
  const [x, y] = [579, 516];
  camera.setAttribute(
    "transform",
    `translate(${round(x + 181 * left)} ${round(y - 16 * left)}) scale(${round(scale * 100) / 100}) translate(${-x} ${-y})`,
  );
}

const wide = read(figure.querySelector(".wide"));
const tall = read(figure.querySelector(".tall"));
/** With the line that leads to it. */
const calendar = wide.svg.querySelectorAll("[data-move=calendar], [data-follows=calendar]");

function drawWide(progress) {
  draw(wide, (id) => ease(within(progress, TIMES[id])));
  moveCamera(wide.camera, ease(within(progress, CAMERA)));
  const openness = within(progress, OPENS);
  for (const element of calendar) element.style.opacity = openness;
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
  const range = [innerHeight * 0.96, innerHeight * 0.5];
  const progressOf = (id) => ease(within(top + tall.tops[id] * scale, range));
  draw(tall, progressOf);
  for (const { label, id } of tall.labels) {
    const least = Math.min(1, ...(NEEDS[id] ?? []).map(progressOf));
    fade(label, within(least, [0.8, 1]));
  }
}

/** What is on the screen, which follows the scrolling a little later. */
let shown;
let frame;

function update() {
  frame = undefined;
  if (isCalm.matches) return;
  if (!isWide.matches) {
    drawTall();
    return;
  }
  const { top, height } = track.getBoundingClientRect();
  const stage = track.firstElementChild;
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
  moveCamera(wide.camera, 1);
  figure.classList.remove("moving");
  for (const { label } of [...wide.labels, ...tall.labels]) fade(label, 1);
  for (const element of calendar) element.style.opacity = "";
  if (!isWide.matches) {
    tall.tops = Object.fromEntries(
      Object.entries(tall.parts).map(([id, { group }]) => [id, group.getBBox().y]),
    );
  }
  request();
}

for (const query of [isWide, isCalm]) query.addEventListener("change", start);
addEventListener("scroll", request, { passive: true });
addEventListener("resize", request);
start();

// Whoever moves through the numbers with the keyboard wants to see them.
figure.addEventListener("focusin", ({ target }) => {
  if (!isWide.matches || !target.matches("[data-num]") || target.style.opacity === "1") return;
  const { bottom } = track.getBoundingClientRect();
  scrollBy({ top: bottom - innerHeight, behavior: "instant" });
});
