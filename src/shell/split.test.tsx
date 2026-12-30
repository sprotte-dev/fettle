// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { useCollapsed } from "../lists/useCollapsed";
import { App } from "./App";
import { openIssue, type History, type Route } from "./history";
import {
  alone,
  closeTab,
  dropOn,
  groupsOf,
  inTab,
  isWaiting,
  join,
  openBeside,
  openInTab,
  savedTabs,
  saveTabs,
  settleHalves,
  show,
  tabsWith,
  visit,
  type Tabs,
} from "./tabs";
import { backend, finishSync, ISSUES, renderApp, selected, STATUSES, useBackend } from "../testing";

useBackend();

const tabs = () => screen.queryAllByRole("tab").map(({ textContent }) => textContent);
const page = (name: string) => screen.getByRole("article", { name });
const pages = () =>
  screen.queryAllByRole("article").flatMap(({ ariaLabel }) => (ariaLabel ? [ariaLabel] : []));

test("the keys belong to one half, and W goes to the other one", async () => {
  const user = await renderApp();
  await user.keyboard("j{Shift>}{Enter}{/Shift}");
  await screen.findByRole("article", { name: "DEMO-4" });
  expect(tabs()).toEqual(["My issuesDEMO-4 Label the tea tins"]);
  await user.keyboard("k");
  expect(selected()).toContain("DEMO-2");

  await user.keyboard("w");
  expect(document.activeElement).toBe(page("DEMO-4"));
  await user.keyboard("s");
  await screen.findByRole("dialog", { name: "Change status of DEMO-4" });
  await user.click(await screen.findByRole("option", { name: "To Do" }));
  await waitFor(() =>
    expect(backend.requests).toEqual([["4", { field: "status", value: STATUSES[0] }]]),
  );

  // A click is enough to go back.
  await user.click(screen.getByRole("option", { name: /DEMO-3/ }));
  await user.keyboard("{Escape}");
  expect(selected()).toContain("DEMO-3");
  expect(pages()).toEqual(["DEMO-4"]);

  await user.keyboard("{Shift>}w{/Shift}");
  expect(tabs()).toEqual(["My issues", "DEMO-4 Label the tea tins"]);
  expect(pages()).toEqual([]);
});

test("the buttons at the side of the mouse belong to the half under it", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}2{/Meta}{Meta>}1{/Meta}j{Shift>}{Enter}{/Shift}w");
  expect(document.activeElement).toBe(page("DEMO-4"));
  const list = screen.getByRole("listbox");
  // On the Mac, there are no pointer events.
  fireEvent.mouseDown(list, { button: 3 });
  fireEvent.mouseUp(list, { button: 3 });
  await screen.findByRole("heading", { name: "Current sprint" });
  expect(pages()).toEqual(["DEMO-4"]);
});

test("only one half shows an issue", async () => {
  const user = await renderApp();
  await user.keyboard("j{Shift>}{Enter}{/Shift}");
  await screen.findByRole("article", { name: "DEMO-4" });

  // Opening it again leads there.
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(page("DEMO-4"));

  // Moving through the list goes on behind the note.
  await user.keyboard("wk{Enter}");
  await screen.findByRole("article", { name: "DEMO-2" });
  await user.keyboard("j");
  screen.getByText("DEMO-4 is open in the other half");
  expect(pages()).toEqual(["DEMO-4"]);
  await user.keyboard("j");
  expect(pages()).toEqual(["DEMO-3", "DEMO-4"]);
});

test("what is typed and pasted goes to the half that was clicked", async () => {
  const user = await renderApp();
  await user.keyboard("j{Shift>}{Enter}{/Shift}");
  await screen.findByRole("article", { name: "DEMO-4" });
  await user.keyboard("k{Enter}");
  const left = await screen.findByRole("article", { name: "DEMO-2" });
  const field = await within(left).findByRole("textbox", { name: "Add a comment" });
  await user.click(field);
  expect(document.activeElement).toBe(field);

  // Like many buttons, it does not take the focus itself.
  page("DEMO-4").addEventListener("mousedown", (event) => event.preventDefault());
  await user.click(page("DEMO-4"));
  expect(document.activeElement).toBe(page("DEMO-4"));

  const items = [{ kind: "file", getAsFile: () => new File(["tea"], "menu.txt") }];
  fireEvent.paste(page("DEMO-4"), {
    clipboardData: { items, types: ["Files"], getData: () => "" },
  });
  await waitFor(() => expect(backend.attached).toEqual([["4", "menu.txt", "tea"]]));
});

test("a text that opens later leaves the focus in the other half", async () => {
  const user = await renderApp();
  await user.keyboard("j");
  // All at once, so that the unfinished text is not read yet.
  act(() => {
    for (const key of ["Enter", "w", "e", "w"]) {
      fireEvent.keyDown(document.activeElement!, { key, shiftKey: key === "Enter" });
    }
  });

  await screen.findByRole("textbox", { name: "Summary" });
  await user.keyboard("k");
  expect(selected()).toContain("DEMO-2");
});

test("comes back after a restart, and only half of it closes at a time", async () => {
  const user = await renderApp();
  await user.keyboard("j{Shift>}{Enter}{/Shift}w");
  cleanup();

  render(<App />);
  await screen.findByRole("article", { name: "DEMO-4" });
  await screen.findAllByRole("option");
  expect(document.activeElement).toBe(page("DEMO-4"));
  await userEvent.keyboard("{Meta>}w{/Meta}");
  expect(pages()).toEqual([]);
  expect(tabs()).toEqual([]);
  within(screen.getByRole("main")).getByRole("heading", { name: "My issues" });
});

test("a tab opens next to the active half, and its menu leaves with it", async () => {
  const user = await renderApp();
  const openMenu = () =>
    user.pointer({ target: screen.getByRole("tab", { name: /DEMO-3/ }), keys: "[MouseRight]" });
  await user.keyboard("j{Shift>}{Enter}{/Shift}");
  await screen.findByRole("article", { name: "DEMO-4" });
  await user.keyboard("j{Meta>}{Enter}{/Meta}w");
  await screen.findByRole("tab", { name: /DEMO-3/ });

  await openMenu();
  await user.click(screen.getByRole("menuitem", { name: /Open side by side/ }));
  await waitFor(() => expect(pages()).toEqual(["DEMO-3", "DEMO-4"]));
  expect(document.activeElement).toBe(page("DEMO-4"));
  expect(tabs()[0]).toBe("My issues");

  await user.keyboard("{Shift>}w{/Shift}");
  await openMenu();
  backend.issues = ISSUES.filter(({ id }) => id !== "3");
  await finishSync({ changed: { issues: ["3"], lists: [{ kind: "mine" }] } });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(tabs()).toHaveLength(2);
});

test("a tab lands on the half where it is dropped", () => {
  const routes = (["mine", "sprint", "recent"] as const).map((kind): Route => ({
    place: { kind },
  }));
  const shown = (tabs: Tabs) =>
    groupsOf(tabs).map((group) =>
      group.map(({ history }) => history.route.place!.kind).join(" | "),
    );

  const split = dropOn(tabsWith(routes), 2, "left");
  expect(shown(split)).toEqual(["recent | mine", "sprint"]);
  expect(split.activeId).toBe(2);
  // It takes the place of the half that it covers.
  expect(shown(dropOn(split, 1, "right"))).toEqual(["recent | sprint", "mine"]);
  // The tab on the screen goes next to its neighbour.
  expect(shown(dropOn(tabsWith(routes), 0, "left"))).toEqual(["mine | sprint", "recent"]);

  expect(shown(closeTab(split, 2))).toEqual(["mine", "sprint"]);
  expect(closeTab(split, 2).activeId).toBe(0);
});

test("a list and its saved filter share the collapsed groups", () => {
  const { result } = renderHook(() => [
    useCollapsed({ kind: "mine" }, "status"),
    useCollapsed({ kind: "mine" }, "status"),
  ]);
  act(() => result.current[0][1](["To Do"]));
  act(() => result.current[1][1]([...result.current[1][0], "Done"]));
  expect(result.current.map(([collapsed]) => collapsed)).toEqual([
    ["To Do", "Done"],
    ["To Do", "Done"],
  ]);
});

test("an issue stays where it is while only the list behind it waits", () => {
  const list: Route = { place: { kind: "mine" } };
  const [first, second] = ISSUES;
  const open = (history: History) => openIssue(history, first, { isPassing: false });
  const two = inTab(tabsWith([list, list]), 1, open);
  const split = settleHalves(two, join(two, 1, 0, "right"));
  expect(isWaiting(split, 1, "list")).toBe(true);

  expect(visit(split, 0, open).activeId).toBe(1);
  // Coming through it in the list leaves it there as well.
  const passed = settleHalves(split, inTab(split, 0, open));
  expect([0, 1].map((id) => isWaiting(passed, id, "issue"))).toEqual([true, false]);

  // Another tab with the list does not lead to the half that waits.
  expect(openInTab(split, list).all).toHaveLength(3);
  // Next to it, the issue is there already, with its own list behind it.
  expect(openBeside(split, 0, alone(first)).all[1].history).toBe(split.all[1].history);
  expect(openBeside(split, 0, alone(second)).all[1].history.route.place).toBeUndefined();
});

test("the half that waits for the other one still does after a restart", () => {
  const list: Route = { place: { kind: "mine" } };
  const two = tabsWith([list, list]);
  const split = settleHalves(two, dropOn(two, 1, "right"));
  const waiting = (tabs: Tabs) => tabs.all.map(({ id }) => isWaiting(tabs, id, "list"));
  expect(waiting(split)).toEqual([true, false]);
  expect(waiting(savedTabs(saveTabs(show(split, 0)))!)).toEqual([true, false]);
});
