// The lesson: shows one key at a time and watches the app next to it. What counts is what happened
// in the app, whether by key, by mouse or by the large keys on this page.

const IS_WINDOWS = navigator.userAgent.includes("Windows");
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** The app uses Command everywhere except on Windows. */
const MOD = IS_WINDOWS ? { ctrlKey: true } : { metaKey: true };
const BOARD = "Kettle repairs";

const find = (selector, within = document) => within.querySelector(selector);
const findAll = (selector, within = document) => [...within.querySelectorAll(selector)];

const stage = find(".stage");
const steps = findAll(".step");
const END = steps.length - 1;
const result = find(".result");
const progress = findAll(".progress button");
const [skipButton, endButton, againButton] = ["skip-step", "end", "again"].map((id) => document.getElementById(id));

nameKeys();

const frame = document.createElement("iframe");
frame.title = "Fettle with made-up data. Press Escape until nothing is open to go back to the lesson.";
frame.src = "../../app/";
find(".window").append(frame);

/** In a narrower window, the choices of the app would not fit next to what they change. */
const NARROWEST = 408;
new ResizeObserver(([{ contentRect }]) => {
  const scale = Math.min(1, contentRect.width / NARROWEST);
  Object.assign(frame.style, scale === 1
    ? { width: "", height: "", transform: "" }
    : { width: `${NARROWEST}px`, height: `${contentRect.height / scale}px`, transform: `scale(${scale})` });
}).observe(frame.parentElement);

let app;
let page;
let step = 0;
let part = 0;
/** What the app showed when the current part began. */
let before;
let isOffline = false;
let isMoving = false;
let lastKey = "";
let lostDialog;
const done = new Set();

/** Everything the lesson needs to know about the app. */
function look() {
  const places = {};
  for (const element of findAll(".page [data-issue]", page)) {
    const column = element.closest("[data-column]")?.dataset.column;
    places[element.dataset.issue] = column ?? find(".status svg", element)?.getAttribute("aria-label");
  }
  const panel = find(".issue-panel .issue-content", page);
  const issue = panel?.dataset.issue;
  return {
    selected: find('.page [data-issue][aria-selected="true"]', page)?.dataset.issue,
    issue,
    status: find('[data-field="status"]', panel ?? page.createElement("div"))?.textContent,
    places,
    title: find(".page .toolbar", page)?.textContent,
    isBoard: find(".page [data-column]", page) !== null,
    isAsking: find("dialog[open]", page) !== null,
    sync: find(".sync", page)?.textContent ?? "",
  };
}

const hasMoved = (now) => Object.entries(now.places).some(([id, place]) => (before.places[id] ?? place) !== place);
const hasNewStatus = (now) =>
  hasMoved(now) || (now.issue !== undefined && now.issue === before.issue && now.status !== before.status);

const waiting = ({ sync }) => Number(sync.match(/^(\d+) changes? waiting/)?.[1] ?? 0);

/** When each part is over. */
const PARTS = [
  [(now) => now.selected !== before.selected || now.issue !== before.issue],
  [(now) => now.issue !== undefined],
  [(now) => now.isAsking || hasNewStatus(now), hasNewStatus],
  [
    (now) => now.isAsking,
    (now) =>
      !now.isAsking && (now.title !== before.title || now.issue !== before.issue || lastKey === "Enter"),
  ],
  [hasMoved],
  [() => isOffline, (now) => waiting(now) > waiting(before), (now) => !isOffline && !/waiting|reach/.test(now.sync)],
  [() => false],
];

function check() {
  if (isMoving) return;
  const now = look();
  if (PARTS[step][part](now)) return finishPart(now);

  // Leaving a choice without choosing leads back to the key that opens it.
  const isLost = (step === 2 || step === 3) && part === 1 && !now.isAsking;
  if (!isLost) {
    clearTimeout(lostDialog);
    lostDialog = undefined;
  } else {
    lostDialog ??= setTimeout(() => {
      lostDialog = undefined;
      if (part === 1 && !isMoving && !look().isAsking) goTo(step, 0);
    }, 400);
  }
}

/** The key goes all the way down, and the next one comes up in its place. */
async function finishPart(now) {
  isMoving = true;
  const { step: from, part: fromPart } = { step, part };
  for (const cap of caps()) cap.classList.add("down");
  await wait(170);
  if (step !== from || part !== fromPart) return;
  const next = steps[step].children[part + 1];
  if (step === 5 && part === 1) say(`The corner of the app says: ${waiting(now)}\u00a0${waiting(now) === 1 ? "change" : "changes"}\u00a0waiting.`);
  if (step === 5 && part === 2) say(`Sent. The corner says: ${now.sync.replace(" ", "\u00a0")}.`);
  if (next) return goTo(step, part + 1);
  done.add(step);
  if (steps[step].dataset.result) say(steps[step].dataset.result);
  await goTo(step + 1, 0);
}

/** Shows a part. The app only changes where the part would not work otherwise. */
async function goTo(nextStep, nextPart, isJump = false) {
  isMoving = true;
  [step, part] = [nextStep, nextPart];
  showPart();
  if (app && (isJump || nextPart === 0)) await prepare(isJump);
  if (step !== nextStep || part !== nextPart) return;
  if (app) before = look();
  isMoving = false;
  // It may have happened already, for example when a click has selected and opened an issue.
  if (app) check();
}

async function prepare(isJump) {
  const now = look();
  if (isJump) {
    find("dialog[open]", page)?.dispatchEvent(new frame.contentWindow.Event("cancel", { cancelable: true }));
    setOffline(false);
    if (step < 4) await show("My issues");
  }
  if ((step === 4 || step === 5) && (isJump || !now.isBoard)) await show(BOARD);
  if (isJump) await wait(60);
}

async function show(list) {
  // A narrow window hides the sidebar.
  if (!find(".sidebar", page)) {
    app.press("b", MOD);
    await wait(60);
  }
  await app.show(list);
  await wait(60);
}

function showPart() {
  const hasFocus = document.activeElement.closest?.(".steps");
  steps.forEach((element, index) => {
    element.hidden = index !== step;
    if (index === step) [...element.children].forEach((child, index) => (child.hidden = index !== part));
  });
  for (const cap of caps()) {
    cap.classList.remove("down", "up");
    // Starts the animation again.
    void cap.offsetWidth;
    if (app) cap.classList.add("up");
  }
  progress.forEach((button, index) => {
    if (index === step) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
    button.classList.toggle("done", done.has(index));
    button.setAttribute("aria-label", `${steps[index].dataset.name}${done.has(index) ? ", done" : ""}`);
    button.title = steps[index].dataset.name;
  });
  const isOver = step === END;
  skipButton.hidden = endButton.hidden = isOver;
  againButton.hidden = !isOver;
  // A key that had the focus is gone.
  if (hasFocus) focusKey();
}

const focusKey = () =>
  find(".part:not([hidden]) :is(.chord, .button)", steps[step]).focus({ preventScroll: true });

const say = (text) => (result.textContent = text);
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));

// Keys

const caps = () => findAll(".part:not([hidden]) .cap", steps[step]);

function press(name) {
  const parts = name.split("+");
  const more = { ...(parts.includes("mod") && MOD), shiftKey: parts.includes("shift") };
  // Choices listen at their text field, which has no focus while the page keeps it.
  const field = find("dialog[open] input", page);
  if (!field) return app.press(parts.at(-1), more);
  const { KeyboardEvent } = frame.contentWindow;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: parts.at(-1), bubbles: true, cancelable: true, ...more }));
}

function matches(event, name) {
  const parts = name.split("+");
  return (
    event.key.toLowerCase() === parts.at(-1).toLowerCase() &&
    (event.metaKey || event.ctrlKey) === parts.includes("mod") &&
    event.shiftKey === parts.includes("shift") &&
    !event.altKey
  );
}

/** Nobody has to click the app first: the keys of the lesson reach it from the page as well. */
function onPageKey(event) {
  if (step === END || event.isComposing || !isStageVisible()) return;
  const isForControl = event.target.closest?.("a, button, summary") && ["Enter", " "].includes(event.key);
  if (isForControl) return;
  if (switchConnection(event)) return;
  const chord = findAll(".part:not([hidden]) .chord", steps[step]).find(({ dataset }) => dataset.keys && matches(event, dataset.keys));
  const isMove = matches(event, "j") || matches(event, "k");
  if (!chord && !isMove) return;
  event.preventDefault();
  press(chord ? chord.dataset.keys : event.key.toLowerCase());
  frame.focus({ preventScroll: true });
}

function onAppKey(event) {
  lastKey = event.key;
  // Outside the Mac there is no Command key, but the app only knows that about Windows.
  if (event.isTrusted && !IS_MAC && !IS_WINDOWS && event.ctrlKey && event.key === "k") {
    event.preventDefault();
    return app.press("k", MOD);
  }
  if (!event.target.closest?.("input, textarea")) switchConnection(event);
}

/** Once nothing is open any more, Escape belongs to the page. */
function leaveWithEscape(event) {
  if (event.key !== "Escape" || event.defaultPrevented || find("dialog[open]", page)) return;
  focusKey();
}

/** W is no key of Fettle. The lesson uses it to take the connection away. */
function switchConnection(event) {
  const wanted = find(".part:not([hidden]) [data-lesson]", steps[step])?.dataset.lesson;
  if (!wanted || event.repeat || !matches(event, "w")) return false;
  event.preventDefault();
  event.stopPropagation();
  setOffline(wanted === "offline");
  return true;
}

function setOffline(value) {
  if (isOffline === value) return;
  isOffline = value;
  app.setOffline(value);
}

function isStageVisible() {
  const { top, bottom } = frame.getBoundingClientRect();
  return Math.min(bottom, innerHeight) - Math.max(top, 0) > (bottom - top) / 2;
}

const nameOf = ({ key }) => (key === "Meta" || key === "Control" ? "mod" : key.toLowerCase());

function showDown(event) {
  // Synthetic keys come from the large keys, which move on their own.
  if (!event.isTrusted) return;
  for (const cap of caps()) if (cap.dataset.key === nameOf(event)) cap.classList.add("down");
}

function showUp(event) {
  // While Command is down, macOS does not say when other keys come up.
  if (nameOf(event) === "mod") return releaseAll();
  for (const cap of caps()) if (cap.dataset.key === nameOf(event)) cap.classList.remove("down");
}

function releaseAll() {
  if (!isMoving) for (const cap of caps()) cap.classList.remove("down");
}

for (const chord of findAll(".chord")) {
  let pointer;
  const release = () => {
    if (!isMoving) for (const cap of findAll(".cap", chord)) cap.classList.remove("down");
  };
  chord.addEventListener("pointerdown", (event) => {
    pointer = event.pointerType;
    for (const cap of findAll(".cap", chord)) cap.classList.add("down");
  });
  for (const name of ["pointerup", "pointercancel", "pointerleave"]) chord.addEventListener(name, release);
  chord.addEventListener("click", (event) => {
    if (!app || isMoving) return;
    const { keys, type, lesson } = chord.dataset;
    if (keys) press(keys);
    if (type) typeText(type);
    if (lesson) setOffline(lesson === "offline");
    // With a keyboard, the next thing to press is in the app. On a phone, the app must not get the
    // focus, because the keyboard of the phone would cover it.
    const isTouch = event.detail > 0 && pointer !== "mouse";
    const isByKey = event.detail === 0;
    if (isTouch || (isByKey && !look().isAsking)) chord.focus({ preventScroll: true });
    else frame.focus({ preventScroll: true });
  });
}

function typeText(text) {
  const field = find("dialog[open] input", page);
  if (!field) return;
  const { HTMLInputElement, Event } = frame.contentWindow;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

// Going through the lesson

progress.forEach((button, index) => button.addEventListener("click", () => jump(index)));
skipButton.addEventListener("click", () => jump(step + 1));
endButton.addEventListener("click", () => jump(END));
againButton.addEventListener("click", () => {
  done.clear();
  jump(0);
});

async function jump(target) {
  if (!app) return;
  say("");
  if (target === END) setOffline(false);
  await goTo(target, 0, target !== END);
  // Return would press the button in the row again instead of the key that is shown now. The app
  // takes the focus as well while it is being prepared.
  if (step === target) focusKey();
}

/** The keys have other names outside the Mac. */
function nameKeys() {
  for (const element of findAll("[data-only]")) element.hidden = (element.dataset.only === "mac") !== IS_MAC;
  if (IS_MAC) return;
  for (const element of findAll("[data-word]")) {
    const change = (text) => text.replace(/Command/, "Ctrl").replace(/command/, "ctrl").replace(/Return/, "Enter").replace(/return/, "enter");
    if (element.hasAttribute("aria-label")) element.setAttribute("aria-label", change(element.getAttribute("aria-label")));
    else element.textContent = change(element.textContent);
  }
}

showPart();
frame.addEventListener("load", async () => {
  app = frame.contentWindow.fettle;
  page = frame.contentDocument;
  await app.ready;
  for (const target of [window, frame.contentWindow]) {
    target.addEventListener("keydown", showDown, { capture: true });
    target.addEventListener("keyup", showUp, { capture: true });
    target.addEventListener("blur", releaseAll);
  }
  addEventListener("keydown", onPageKey);
  frame.contentWindow.addEventListener("keydown", onAppKey, { capture: true });
  frame.contentWindow.addEventListener("keydown", leaveWithEscape);
  before = look();
  new frame.contentWindow.MutationObserver(check).observe(page.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-selected", "aria-label", "open"],
  });
});
