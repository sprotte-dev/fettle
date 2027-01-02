// Runs inside the real app with `bun run measure`. It presses keys and waits until the result is
// on screen. The Rust side is in `src-tauri/src/measure.rs`.
import { invoke } from "@tauri-apps/api/core";
import { IS_MAC } from "./shared/system";

const MOD = IS_MAC ? { metaKey: true } : { ctrlKey: true };
const RUNS = 30;
/** As many issues change together. */
const SEVERAL = 100;
const LONGEST_WAIT = 5000;
/** The first read also creates and fills the database. */
const STARTUP_TIMEOUT = 30_000;
/** All ten writes and the last paint, even on a slow disk. */
const SYNC_TIMEOUT = 120_000;

export async function measure() {
  // A normal backend has no such command. Never send keys to a live account.
  const enabled = await invoke<boolean>("measure_mode").catch(() => false);
  if (enabled !== true) return;

  const { results, failed } = await run().then(
    (results) => ({ results, failed: false }),
    (error) => ({ results: String(error), failed: true }),
  );
  await invoke("report", { results, failed });
}

async function run() {
  await shown(() => find('[aria-selected="true"]') !== null, STARTUP_TIMEOUT);
  await checkStyles();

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
  const selectSeveral: number[] = [];
  const openSeveral: number[] = [];
  const changeSeveral: number[] = [];

  for (let run = 0; run < RUNS; run++) {
    const before = selectedRow();
    move.push(
      await time(
        () => press("ArrowDown"),
        () => selectedRow() !== before,
      ),
    );
    open.push(
      await time(
        () => press("Enter"),
        () => find(".rich-text") !== null,
      ),
    );
    const title = issueTitle();
    next.push(
      await time(
        () => press("j"),
        () => issueTitle() !== title && find(".rich-text") !== null,
      ),
    );
    back.push(
      await time(
        () => press("Escape"),
        () => find(".issue") === null,
      ),
    );

    openSearch.push(
      await time(
        () => press("k", MOD),
        () => find(".palette .row") !== null,
      ),
    );
    // DEMO-1000 would also find DEMO-10000.
    const key = `DEMO-${1100 + run * 100}`;
    search.push(
      await time(
        () => type(key),
        () => find(".palette .key")?.textContent === key,
      ),
    );
    press("k", MOD);
    await shown(() => find(".palette") === null);

    openStatus.push(
      await time(
        () => press("s"),
        () => find(".choice") !== null,
      ),
    );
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
    openBoard.push(
      await time(
        () => goTo("Kettle board"),
        () => selectedColumn() !== null,
      ),
    );
    const start = selectedColumn()!;
    const right = start.nextElementSibling !== null;
    const target = right ? start.nextElementSibling : start.previousElementSibling;
    if (!target) throw new Error("The board has no adjacent column.");
    const across = () => press(right ? "ArrowRight" : "ArrowLeft");
    nextColumn.push(await time(across, () => selectedColumn() === target));
    const card = selectedRow();
    const back = () => press(right ? "ArrowLeft" : "ArrowRight", { shiftKey: true });
    moveCard.push(await time(back, () => selectedRow() === card && selectedColumn() === start));
    // Until it is saved, the board would open with the card in its old column and then move it, and
    // the selection with it.
    await shown(() => find(".card[data-waiting]") === null);
    openProject.push(
      await time(
        () => goTo("Kettles"),
        () => find(".list .row") !== null,
      ),
    );
  }

  const extend = (key: string) => press(key, { shiftKey: true });
  for (let count = 2; count < SEVERAL; count++) {
    extend("ArrowDown");
    await shown(() => countSelected() === count);
  }
  for (let run = 0; run < RUNS; run++) {
    selectSeveral.push(
      await time(
        () => extend("ArrowDown"),
        () => countSelected() === SEVERAL,
      ),
    );
    openSeveral.push(
      await time(
        () => press("a"),
        () => find(".choice") !== null,
      ),
    );
    // Everybody gets the same, and the next time nobody does.
    const before = assigneesOfSelected()[0];
    changeSeveral.push(
      await time(
        () => press("Enter", { target: find(".palette input")! }),
        () =>
          find(".palette") === null &&
          assigneesOfSelected().every((assignee) => assignee !== before),
      ),
    );
    extend("ArrowUp");
    await shown(() => countSelected() === SEVERAL - 1);
  }
  press("Escape");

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
    selectSeveral,
    openSeveral,
    changeSeveral,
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

/** Both were broken before, and no other test sees it: they depend on the WebKit and on the build. */
async function checkStyles() {
  const root = document.documentElement;
  const chosen = root.style.colorScheme;
  const colors = ["light", "dark"].map((scheme) => {
    root.style.colorScheme = scheme;
    return getComputedStyle(root).backgroundColor;
  });
  root.style.colorScheme = chosen;
  if (colors[0] === colors[1]) throw new Error("Light and dark have the same colors.");

  press("q");
  await shown(() => find(".query-bar textarea") !== null);
  const field = find(".query-bar textarea")!;
  const height = field.clientHeight;
  type("project = DEMO AND ".repeat(50), ".query-bar textarea");
  await shown(() => field.clientHeight > height);

  goTo("My issues");
  await shown(() => selectedRow() !== undefined);
}

/** The time between two frames while the list scrolls and syncs change every issue 10 times. */
export async function scrollDuringSync() {
  const list = document.querySelector(".list")!;
  const gaps: number[] = [];
  let previous: number | undefined;
  function lastRound(now: number) {
    if (previous !== undefined) gaps.push(now - previous);
    previous = now;
    const summary = list.querySelector(".summary")?.textContent;
    if (summary?.endsWith(" 10 times")) {
      if (!gaps.length) throw new Error("Sync finished before the first scroll frame.");
      return true;
    }
    list.scrollTop += 20;
    return false;
  }
  await shown(lastRound, SYNC_TIMEOUT, invoke("change_issues"));
  return gaps;
}

async function time(act: () => void, isDone: () => boolean) {
  const start = performance.now();
  act();
  await shown(isDone);
  return performance.now() - start;
}

/** Resolves once the condition holds and the browser has painted that state. */
async function shown(
  isDone: (now: number) => boolean,
  timeout = LONGEST_WAIT,
  work?: Promise<unknown>,
) {
  let frame = 0;
  let timer = 0;
  async function watch() {
    let now;
    do {
      now = await new Promise<number>((resolve) => {
        frame = requestAnimationFrame(resolve);
      });
    } while (!isDone(now));
  }
  // A hidden window can stop painting, and the worker can fail before the next frame.
  const deadline = new Promise<never>((_, reject) => {
    timer = window.setTimeout(
      () => reject(new Error(`This never happened: ${String(isDone)}`)),
      timeout,
    );
  });
  try {
    await Promise.race([Promise.all([watch(), work]), deadline]);
  } finally {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  }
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
  const input = find(selector)!;
  // React only notices the change through the native setter.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const find = (selector: string) => document.querySelector(selector);
const selectedRow = () => find('[aria-selected="true"]')?.id;
const selectedColumn = () => find('.card[aria-selected="true"]')?.closest(".column") ?? null;
const selectedStatus = () => find('.list [aria-selected="true"] .status-icon')?.ariaLabel;
const countSelected = () => parseInt(find(".selection strong")?.textContent ?? "0");
const assigneesOfSelected = () =>
  [...document.querySelectorAll('.row[aria-checked="true"] .assignee')].map(
    ({ textContent }) => textContent,
  );
const issueTitle = () => find(".issue h1")?.textContent;
