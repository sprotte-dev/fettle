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
  const openStatus: number[] = [];
  const changeStatus: number[] = [];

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
      await time(() => press("k", true), () => find(".palette .row") !== null),
    );
    const key = `DEMO-${1000 + run * 100}`;
    search.push(await time(() => type(key), () => find(".palette .key")?.textContent === key));
    press("k", true);
    await shown(() => find(".palette") === null);

    openStatus.push(await time(() => press("s"), () => find(".choice") !== null));
    const status = selectedStatus();
    changeStatus.push(
      await time(
        () => press("Enter", false, find(".palette input")!),
        () => selectedStatus() !== status && find(".palette") === null,
      ),
    );
  }

  const scroll = await scrollDuringSync();
  const results = { move, open, next, back, openSearch, search, openStatus, changeStatus, scroll };
  const lines = Object.entries(results).map(([action, times]) => {
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)].toFixed(0);
    const slowest = times[times.length - 1].toFixed(0);
    return `${action.padEnd(13)} median ${median} ms, slowest ${slowest} ms`;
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

function press(key: string, metaKey = false, target: EventTarget = window) {
  const options = { key, metaKey, bubbles: true, cancelable: true };
  target.dispatchEvent(new KeyboardEvent("keydown", options));
}

function type(text: string) {
  const input = document.querySelector<HTMLInputElement>(".palette input")!;
  // React only notices the change through the native setter.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const find = (selector: string) => document.querySelector(selector);
const selectedRow = () => find('[aria-selected="true"]')?.id;
const selectedStatus = () => find('.list [aria-selected="true"] .status-icon')?.ariaLabel;
const issueTitle = () => find(".issue h1")?.textContent;
