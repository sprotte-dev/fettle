// Runs inside the real app with `bun run measure`. It presses keys and waits until the result is
// on screen. The Rust side is in `src-tauri/src/measure.rs`.
import { invoke } from "@tauri-apps/api/core";

const RUNS = 30;
/** Nothing takes this long unless the script waits for something that never comes. */
const LONGEST_WAIT = 5000;

export async function measure() {
  await invoke("report", { results: await run().catch(String) });
}

async function run() {
  await shown(() => find('[aria-selected="true"]') !== null);

  const move: number[] = [];
  const open: number[] = [];
  const next: number[] = [];
  const back: number[] = [];
  const openSearch: number[] = [];
  const search: number[] = [];
  const openStatus: number[] = [];
  const changeStatus: number[] = [];
  const filter: number[] = [];
  const openBoard: number[] = [];
  const nextColumn: number[] = [];
  const moveCard: number[] = [];
  const openProject: number[] = [];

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
      await time(() => press("k", { metaKey: true }), () => find(".palette .row") !== null),
    );
    // DEMO-1000 would also find DEMO-10000.
    const key = `DEMO-${1100 + run * 100}`;
    search.push(await time(() => type(key), () => find(".palette .key")?.textContent === key));
    press("k", { metaKey: true });
    await shown(() => find(".palette") === null);

    openStatus.push(await time(() => press("s"), () => find(".choice") !== null));
    const status = selectedStatus();
    changeStatus.push(
      await time(
        () => press("Enter", { target: find(".palette input")! }),
        () => selectedStatus() !== status && find(".palette") === null,
      ),
    );
  }

  press("f");
  await shown(() => find(".filter-bar") !== null);
  for (let run = 0; run < RUNS; run++) {
    const text = `number ${1000 + run * 100} `;
    const isFound = () => find(".list .summary")?.textContent?.includes(text) ?? false;
    filter.push(await time(() => type(text, ".filter-bar input"), isFound));
  }
  press("Escape", { target: find(".filter-bar input")! });
  press("Escape");
  await shown(() => find(".filter-bar") === null);

  for (let run = 0; run < RUNS; run++) {
    openBoard.push(await time(() => goTo("Kettle board"), () => find(".card") !== null));
    const before = selectedRow();
    nextColumn.push(await time(() => press("ArrowRight"), () => selectedRow() !== before));
    const column = selectedColumn();
    const back = () => press("ArrowLeft", { shiftKey: true });
    moveCard.push(await time(back, () => selectedColumn() !== column));
    openProject.push(await time(() => goTo("Kettles"), () => find(".list .row") !== null));
  }

  goTo("My issues");
  await shown(() => find('.list[aria-label="My issues"] .row') !== null);
  const scroll = await scrollDuringSync();
  const results = {
    move,
    open,
    next,
    back,
    openSearch,
    search,
    openStatus,
    changeStatus,
    filter,
    openBoard,
    nextColumn,
    moveCard,
    openProject,
    scroll,
  };
  const lines = Object.entries(results).map(([action, times]) => {
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)].toFixed(0);
    const slowest = times[times.length - 1].toFixed(0);
    return `${action.padEnd(13)} median ${median} ms, slowest ${slowest} ms`;
  });
  return lines.join("\n");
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
  const start = performance.now();
  do {
    await frame();
    if (performance.now() - start > LONGEST_WAIT) throw `This never happened: ${isDone}`;
  } while (!isDone());
  await new Promise((resolve) => setTimeout(resolve));
}

interface Press extends KeyboardEventInit {
  target?: EventTarget;
}

function press(key: string, { target = window, ...options }: Press = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
}

/** Clicks a list or board in the sidebar. */
function goTo(name: string) {
  const buttons = [...document.querySelectorAll<HTMLElement>("nav button")];
  buttons.find((button) => button.textContent === name)!.click();
}

function type(text: string, selector = ".palette input") {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  // React only notices the change through the native setter.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const find = (selector: string) => document.querySelector(selector);
const selectedRow = () => find('[aria-selected="true"]')?.id;
const selectedColumn = () => find('.card[aria-selected="true"]')?.closest(".column")?.ariaLabel;
const selectedStatus = () => find('.list [aria-selected="true"] .status-icon')?.ariaLabel;
const issueTitle = () => find(".issue h1")?.textContent;
