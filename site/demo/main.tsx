// The real window of Fettle in a browser. The address says what it shows, for example
// ?theme=dark&list=Shop sprint&open=SHOP-142
// With ?screenshot, it looks like the app on a Mac.
import "./clock";
import { createRoot } from "react-dom/client";
import "../../src/styles.css";
import { applyAppearance } from "../../src/setup/appearance";
import { App } from "../../src/shell/App";
import { controls, start } from "./backend";
import { adaptKeys } from "./keys";
import "./main.css";

const options = new URLSearchParams(location.search);

const theme = options.get("theme");
if (theme) localStorage.setItem("appearance", theme);
start();
applyAppearance();
document.documentElement.classList.toggle("framed", options.has("framed"));
if (!options.has("screenshot")) adaptKeys();
// Otherwise, the middle button would open a link without asking `backend.ts`.
document.getElementById("root")!.addEventListener("auxclick", (event) => {
  if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
});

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
