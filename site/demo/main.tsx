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
document.documentElement.classList.toggle("framed", options.has("framed"));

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

/** Opens a list, a board or a dashboard by its name in the sidebar. */
async function show(name: string) {
  const item = await wait(() =>
    [...document.querySelectorAll(".sidebar .name")].find(
      ({ textContent }) => textContent === name,
    ),
  );
  item.click();
  await wait(() => document.querySelector("[data-issue]"));
}

/** Opens an issue that is in the list or on the board. */
async function open(key: string) {
  const id = controls.idOf(key);
  (await wait(() => document.querySelector(`[data-issue="${id}"]`))).click();
  await wait(() => document.querySelector(".issue-panel"));
}

await wait(() => document.querySelector("[data-issue]"));
const list = options.get("list");
if (list) await show(list);
const key = options.get("open");
if (key) await open(key);
if (options.has("offline")) controls.goOffline();
if (options.has("conflict")) controls.addConflict();
