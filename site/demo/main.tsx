// The real window of Fettle in a browser. The address says what it shows, for example
// ?theme=dark&list=Shop sprint&open=SHOP-142
import "./clock";
import { createRoot } from "react-dom/client";
import "../../src/styles.css";
import { applyAppearance } from "../../src/setup/appearance";
import { App } from "../../src/shell/App";
import { controls, start } from "./backend";
import "./main.css";

const options = new URLSearchParams(location.search);

// Every visitor and every screenshot starts the same way.
try {
  localStorage.clear();
  const theme = options.get("theme");
  if (theme) localStorage.setItem("appearance", theme);
} catch {
  // A private window may not have any storage.
}
applyAppearance();

if (window !== window.parent) {
  // The window of an app always wants the focus. On a page, that would scroll to it.
  const { focus } = HTMLElement.prototype;
  let isUsed = false;
  HTMLElement.prototype.focus = function (options) {
    if (isUsed) focus.call(this, { preventScroll: true, ...options });
  };
  for (const event of ["pointerdown", "keydown"]) {
    // A script of the page around it can press keys without taking the focus.
    addEventListener(event, ({ isTrusted }) => (isUsed ||= isTrusted), { capture: true });
  }
}

start();
createRoot(document.getElementById("root")!).render(<App />);

const wait = (find: () => Element | null | undefined) =>
  new Promise<HTMLElement>((resolve) => {
    const look = () => {
      const found = find();
      if (found) resolve(found as HTMLElement);
      else setTimeout(look, 15);
    };
    look();
  });

const actions = {
  /** Opens a list or board by its name in the sidebar. */
  async show(name: string) {
    // A narrow window hides the sidebar.
    if (!document.querySelector(".sidebar")) actions.press("b", { metaKey: true });
    const item = await wait(() =>
      [...document.querySelectorAll(".sidebar button")].find((button) => button.textContent?.trim() === name),
    );
    item.click();
    await wait(() => document.querySelector("[data-issue]"));
  },
  /** Opens an issue that is in the list or on the board. */
  async open(key: string) {
    const id = controls.idOf(key);
    (await wait(() => document.querySelector(`[data-issue="${id}"]`))).click();
    await wait(() => document.querySelector(".issue-panel"));
  },
  /** Presses a key as the user would, such as "k" with { metaKey: true }. */
  press(key: string, more: KeyboardEventInit = {}) {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));
  },
};

const ready = (async () => {
  await wait(() => document.querySelector("[data-issue]"));
  const list = options.get("list");
  if (list) await actions.show(list);
  const key = options.get("open");
  if (key) await actions.open(key);
  if (options.has("offline")) controls.setOffline(true);
  if (options.has("conflict")) controls.addConflict();
})();

/** For the page around it, when both come from the same place. */
Object.assign(window, { fettle: { ready, ...actions, ...controls } });
