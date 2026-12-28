// The line at the left is the present. What it has passed has happened.
const now = document.querySelector(".now");
const clock = now.querySelector("output");
const parts = [...document.querySelectorAll(".run, .stop")];
const shots = [...document.querySelectorAll(".shot")];
const themeColor = document.querySelector('meta[name="theme-color"]');

// Copper, darker copper, bronze, brass, first green, more of it, patina. Dark ink stays readable on all of them.
const metal = [
  [0, "#d9804c"],
  [14, "#cb7040"],
  [24, "#cf8a37"],
  [31, "#cfa440"],
  [35, "#a9b564"],
  [40, "#76b286"],
  [50, "#52ae9a"],
].map(([time, hex]) => [time, [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))]);

function groundAt(time) {
  const next = Math.max(1, metal.findIndex(([start]) => start >= time));
  const [startTime, start] = metal[next - 1];
  const [endTime, end] = metal[next];
  const share = (time - startTime) / (endTime - startTime);
  return `rgb(${start.map((value, i) => Math.round(value + (end[i] - value) * share)).join(" ")})`;
}

function timeAt(y) {
  let time = 0;
  for (const part of parts) {
    const { top, height } = part.getBoundingClientRect();
    if (y < top) break;
    // The clock waits in the part where eight actions are ready at the same time.
    if (part.dataset.hold) time = Number(part.dataset.hold);
    else {
      const [from, to] = [Number(part.dataset.from), Number(part.dataset.to)];
      time = from + Math.min(1, (y - top) / height) * (to - from);
    }
  }
  return time;
}

let isPlanned = false;
let shown;
function draw() {
  isPlanned = false;
  const y = now.getBoundingClientRect().top;
  const time = timeAt(y);
  const text = (Math.floor(time * 10) / 10).toFixed(1);
  if (text !== shown) {
    shown = text;
    clock.textContent = text;
    const ground = groundAt(time);
    document.documentElement.style.setProperty("--ground", ground);
    themeColor.content = ground;
    // At the start, the clock covers the 0 of the ruler.
    document.documentElement.classList.toggle("is-running", time >= 0.5);
  }
  for (const shot of shots) {
    // In the crowd, each picture changes when the line reaches it.
    const isPast = shot.closest(".stop")
      ? y >= shot.getBoundingClientRect().top + 24
      : time >= Number(shot.dataset.at);
    shot.classList.toggle("is-past", isPast);
  }
}
function plan() {
  if (isPlanned) return;
  isPlanned = true;
  requestAnimationFrame(draw);
}
addEventListener("scroll", plan, { passive: true });
addEventListener("resize", plan);
addEventListener("load", plan);
draw();
