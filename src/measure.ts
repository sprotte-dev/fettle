// Runs inside the real app with `bun run measure`. It presses keys and waits until the result is
// on screen. The Rust side is in `src-tauri/src/measure.rs`.
import { invoke } from "@tauri-apps/api/core";

const RUNS = 30;

export async function measure() {
  await shown(() => find('[aria-selected="true"]') !== null);

  const move: number[] = [];
  const open: number[] = [];
  const next: number[] = [];
  const back: number[] = [];
  const openSearch: number[] = [];
  const search: number[] = [];

  for (let run = 0; run < RUNS; run++) {
    const before = selectedRow();
    move.push(await time(() => press("ArrowDown"), () => selectedRow() !== before));
    open.push(await time(() => press("Enter"), () => find(".rich-text") !== null));
    const title = issueTitle();
    next.push(
      await time(() => press("j"), () => issueTitle() !== title && find(".rich-text") !== null),
    );
    back.push(await time(() => press("Escape"), () => find(".issue") === null));

    openSearch.push(
      await time(() => press("k", true), () => find(".search .row") !== null),
    );
    const key = `DEMO-${1000 + run * 100}`;
    search.push(await time(() => type(key), () => find(".search .key")?.textContent === key));
    press("k", true);
    await shown(() => find(".search") === null);
  }

  const results = { move, open, next, back, openSearch, search, scroll: await scrollDuringSync() };
  const lines = Object.entries(results).map(([action, times]) => {
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)].toFixed(0);
    const slowest = times[times.length - 1].toFixed(0);
    return `${action.padEnd(12)} median ${median} ms, slowest ${slowest} ms`;
  });
  await invoke("report", { results: lines.join("\n") });
}

/** The time between two frames while the list scrolls and syncs change every issue 10 times. */
async function scrollDuringSync() {
  const list = document.querySelector(".list")!;
  await invoke("change_issues");

  const gaps: number[] = [];
  let previous = await frame();
  while (!find(".summary")!.textContent!.endsWith(" 10 times")) {
    list.scrollTop += 20;
    const now = await frame();
    gaps.push(now - previous);
    previous = now;
  }
  return gaps;
}

const frame = () => new Promise<number>(requestAnimationFrame);

async function time(act: () => void, isDone: () => boolean) {
  const start = performance.now();
  act();
  await shown(isDone);
  return performance.now() - start;
}

/** Resolves once the condition holds and the browser has painted that state. */
async function shown(isDone: () => boolean) {
  do {
    await frame();
  } while (!isDone());
  await new Promise((resolve) => setTimeout(resolve));
}

function press(key: string, metaKey = false) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey, cancelable: true }));
}

function type(text: string) {
  const input = document.querySelector<HTMLInputElement>(".search input")!;
  // React only notices the change through the native setter.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const find = (selector: string) => document.querySelector(selector);
const selectedRow = () => find('[aria-selected="true"]')?.id;
const issueTitle = () => find(".issue h1")?.textContent;
