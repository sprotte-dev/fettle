// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import { App } from "./App";
import * as commands from "../backend";
import { NO_FILTER } from "../shared/filter";
import {
  backend,
  finishSync,
  ISSUES,
  openIssue,
  renderApp,
  selected,
  useBackend,
} from "../testing";

useBackend();

const tabs = () => screen.queryAllByRole("tab").map(({ textContent }) => textContent);
const activeTab = () => screen.getByRole("tab", { selected: true }).textContent;
const page = () => screen.getByRole("article");

async function openInTab(user: UserEvent, name: RegExp) {
  await user.keyboard("{Meta>}");
  await user.click(screen.getByRole("option", { name }));
  await user.keyboard("{/Meta}");
  await screen.findByRole("tab", { name });
}

test("opens an issue in a tab of its own, which stays with that issue", async () => {
  const user = await renderApp();
  expect(tabs()).toEqual([]);

  await openInTab(user, /DEMO-4/);
  expect(activeTab()).toBe("My issues");
  expect(selected()).toContain("DEMO-2");
  expect(backend.inTabs).toEqual(["4"]);

  await user.keyboard("{Control>}{Tab}{/Control}");
  expect(page()).toHaveProperty("ariaLabel", "DEMO-4");
  expect(document.activeElement).toBe(page());
  await user.keyboard("jz{Escape}");
  expect(page()).toHaveProperty("ariaLabel", "DEMO-4");
  expect(screen.queryByRole("listbox")).toBeNull();

  await user.keyboard("{Meta>}w{/Meta}");
  expect(tabs()).toEqual([]);
  expect(selected()).toContain("DEMO-2");
});

test("a tab has the name of the issue that is open in its list", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}t{/Meta}{Enter}");
  expect(activeTab()).toContain("DEMO-2");
  await user.keyboard("j");
  expect(activeTab()).toContain("DEMO-4");
  await user.keyboard("{Meta>}2{/Meta}{Meta>}{ArrowLeft}{/Meta}");
  expect(activeTab()).toContain("DEMO-4");
  await user.keyboard("{Escape}");
  expect(tabs()).toEqual(["My issues", "My issues"]);
});

test("holding a key opens or closes only one tab", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}{t>3/}{/Meta}");
  expect(tabs()).toHaveLength(2);
  await user.keyboard("{Meta>}{Enter>3/}{/Meta}");
  expect(tabs()).toHaveLength(3);
  expect(activeTab()).toBe("My issues");
  await user.keyboard("{Meta>}{w>3/}{/Meta}");
  expect(tabs()).toHaveLength(2);
});

test("goes to the tab that has the issue already", async () => {
  const user = await renderApp();
  await openInTab(user, /DEMO-4/);
  await user.keyboard("j{Meta>}{Enter}{/Meta}");
  expect(tabs()).toHaveLength(2);
  expect(activeTab()).toContain("DEMO-4");

  await user.keyboard("{Meta>}k{/Meta}demo-4");
  await within(screen.getByRole("dialog")).findByRole("option", { name: "Open DEMO-4" });
  await user.keyboard("{Meta>}{Enter}{/Meta}");
  expect(tabs()).toHaveLength(2);
});

test("Cmd+Enter belongs to the comment or the button that has the focus", async () => {
  const user = await openIssue();
  await user.keyboard("cFirst{Meta>}{Enter}{/Meta}");
  await screen.findByText("Not sent yet");
  expect(tabs()).toEqual([]);

  screen.getByRole("button", { name: /Current sprint/ }).focus();
  await user.keyboard("{Meta>}{Enter}{/Meta}");
  expect(tabs()).toEqual([expect.stringContaining("DEMO-2"), "Current sprint"]);
});

test("a tab opens in the background without disturbing the user, and keeps the focus for later", async () => {
  const user = await openIssue();
  const field = screen.getByRole("textbox", { name: "Add a comment" });
  await user.keyboard("c");
  // In WebKit, a click never gives the focus to a button.
  fireEvent.click(screen.getByRole("button", { name: /Current sprint/ }), { metaKey: true });
  expect(tabs()).toHaveLength(2);
  expect(document.activeElement).toBe(field);
  await openInTab(user, /DEMO-4/);
  expect(document.activeElement).toBe(field);

  await user.click(screen.getByRole("tab", { name: "Current sprint" }));
  expect(screen.queryByRole("article")).toBeNull();
  await user.click(screen.getByRole("tab", { name: /DEMO-2/ }));
  expect(document.activeElement).toBe(page());
});

test("Cmd+W does not close the window while a dialog covers the tabs", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}t{/Meta}{Meta>}k{/Meta}");
  const press = () => fireEvent.keyDown(document.activeElement!, { key: "w", metaKey: true });
  expect(press()).toBe(false);
  expect(tabs()).toHaveLength(2);
});

test("a saved filter and the issue next to it are there again after a restart", async () => {
  const names = {};
  const filter = { ...NO_FILTER, text: "kettle" };
  const arrangement = { sort: "updated", group: "none" } as const;
  backend.savedFilters = [
    { id: 1, name: "Kettles", view: { list: { kind: "mine" }, filter, names, arrangement } },
  ];
  const user = await renderApp();
  await user.keyboard("{Meta>}t{/Meta}");
  await user.click(await screen.findByRole("button", { name: "Kettles" }));
  await user.click(screen.getByRole("option", { name: /DEMO-3/ }));
  cleanup();

  // The filters arrive last.
  let finish = () => {};
  const read = vi
    .spyOn(commands, "listSavedFilters")
    .mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(backend.savedFilters))),
    );
  onTestFinished(() => read.mockRestore());
  render(<App />);
  await screen.findByRole("article", { name: "DEMO-3" });
  await act(async () => finish());
  await screen.findByRole("heading", { name: "Kettles" });
  expect((await screen.findAllByRole("option")).length).toBe(2);
  expect(selected()).toContain("DEMO-3");
  expect(document.activeElement).toBe(screen.getByRole("listbox"));
});

test("a saved filter in a tab keeps the order that is not saved yet", async () => {
  const arrangement = { sort: "updated", group: "none" } as const;
  const view = {
    list: { kind: "mine" },
    filter: { ...NO_FILTER, text: "e" },
    names: {},
    arrangement,
  } as const;
  backend.savedFilters = [{ id: 1, name: "Kettles", view }];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kettles" }));
  await user.keyboard("vstatus{Enter}");
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  await screen.findByText("To Do");

  await user.keyboard("{Meta>}t{/Meta}{Control>}{Tab}{/Control}");
  await screen.findByRole("heading", { name: "Kettles" });
  screen.getByText("To Do");
  await user.click(screen.getByRole("button", { name: "Kettles" }));
  expect(screen.queryByText("To Do")).toBeNull();
});

test("every tab has its own way back", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}t{/Meta}");
  await user.keyboard("{Meta>}2{/Meta}");
  expect(tabs()).toEqual(["My issues", "Current sprint"]);
  await user.keyboard("{Control>}{Shift>}{Tab}{/Shift}{/Control}");
  expect(screen.getByRole("button", { name: "Go back" })).toHaveProperty("disabled", true);
  await user.keyboard("{Control>}{Tab}{/Control}{Meta>}{ArrowLeft}{/Meta}");
  expect(tabs()).toEqual(["My issues", "My issues"]);
});

test("the buttons at the side of the mouse go back and forward", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}2{/Meta}");
  const press = (button: number) => {
    fireEvent.mouseDown(document.body, { button });
    // Otherwise, the web view would go through its own history.
    expect(fireEvent.mouseUp(document.body, { button })).toBe(false);
  };
  press(3);
  screen.getByRole("heading", { name: "My issues" });
  press(3);
  press(4);
  screen.getByRole("heading", { name: "Current sprint" });

  await user.keyboard("{Meta>}k{/Meta}");
  press(3);
  screen.getByRole("heading", { name: "Current sprint" });
});

test("brings the tabs back after a restart, except for a single one", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}2{/Meta}{Meta>}1{/Meta}");
  await openInTab(user, /DEMO-4/);
  await user.keyboard("{Meta>}2{/Meta}");
  cleanup();

  render(<App />);
  await screen.findByRole("tab", { name: /DEMO-4 / });
  expect(activeTab()).toBe("Current sprint");
  await userEvent.click(screen.getByRole("button", { name: /Close DEMO-4/ }));
  cleanup();

  await renderApp();
  screen.getByRole("heading", { name: "My issues" });
  expect(tabs()).toEqual([]);
});

test("closes the tab of an issue that is gone", async () => {
  const user = await renderApp();
  await openInTab(user, /DEMO-4/);
  await user.keyboard("{Control>}{Tab}{/Control}");
  backend.issues = ISSUES.filter(({ id }) => id !== "4");
  await finishSync({ changed: { issues: ["4"], lists: [{ kind: "mine" }] } });
  await waitFor(() => expect(tabs()).toEqual([]));
  screen.getByRole("heading", { name: "My issues" });
});

test("opens what the search finds in a new tab", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}k{/Meta}");
  const dialog = within(screen.getByRole("dialog", { name: "Search" }));
  await user.keyboard("current sprint");
  await dialog.findByRole("option", { name: /Go to Current sprint/ });
  await user.keyboard("{Meta>}{Enter}{/Meta}");
  expect(tabs()).toEqual(["My issues", "Current sprint"]);
  expect(activeTab()).toBe("My issues");
});
