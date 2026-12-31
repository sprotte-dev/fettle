// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Issue } from "../backend";
import {
  backend,
  EMPTY_CONTENT,
  finishSync,
  ISSUES,
  openIssue,
  renderApp,
  useBackend,
} from "../testing";
import { App } from "./App";

useBackend();

// React reports every error that it catches.
beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** No component expects this, so showing it fails. */
const BROKEN = null as never;
const PROJECT = { id: "1", key: "TEA", name: "Tea", isChosen: true, boards: [], releases: [] };

const message = (title: string) => screen.findByRole("heading", { name: title });
const retry = () => screen.getByRole("button", { name: /^Try again/ });

const breakIssue = (id: string) => {
  backend.contents[id] = { ...EMPTY_CONTENT, links: BROKEN };
};

function breakList() {
  backend.issues = ISSUES.map((issue): Issue => ({ ...issue, status: BROKEN }));
  return finishSync({ changed: { lists: [{ kind: "mine" }] } });
}

test("a list that fails leaves the rest of the window alone", async () => {
  backend.lists.sprint = [];
  const user = await renderApp();
  await breakList();

  await message("My issues could not be shown");
  expect(document.activeElement).toBe(retry());
  await user.keyboard("{Enter}");
  await message("My issues could not be shown");
  expect(document.activeElement).toBe(retry());
  // It is the place that the other way out would lead to.
  expect(screen.queryByRole("button", { name: /^Go to My issues/ })).toBeNull();

  await user.keyboard("{Meta>}2{/Meta}");
  await screen.findByRole("heading", { name: "Current sprint" });
  expect(screen.queryByText(/could not be shown/)).toBeNull();

  await user.keyboard("{Meta>}1{/Meta}");
  await message("My issues could not be shown");
  backend.issues = ISSUES;
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  await user.click(retry());
  expect(await screen.findAllByRole("option")).toHaveLength(4);
});

test("leads from another list to My issues", async () => {
  backend.lists.sprint = ["1"];
  const user = await renderApp();
  backend.issues = [{ ...ISSUES[0], status: BROKEN }];
  await user.keyboard("{Meta>}2{/Meta}");
  await message("Current sprint could not be shown");

  backend.issues = ISSUES;
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  await user.click(screen.getByRole("button", { name: /^Go to My issues/ }));
  expect(await screen.findAllByRole("option")).toHaveLength(4);

  // The sync has repaired the other list as well.
  await user.keyboard("{Meta>}2{/Meta}");
  await screen.findByRole("heading", { name: "Current sprint" });
  expect(await screen.findAllByRole("option")).toHaveLength(1);
});

test("an issue that fails leaves its list alone, and the next one works", async () => {
  breakIssue("2");
  breakIssue("4");
  const user = await renderApp();
  // The list comes from memory after this.
  await user.keyboard("{Meta>}2{/Meta}{Meta>}1{/Meta}{Enter}");
  await message("DEMO-2 could not be shown");
  expect(document.activeElement).toBe(retry());
  expect(screen.getAllByRole("option")).toHaveLength(4);

  // The second one fails while the message of the first one is on the screen.
  await user.keyboard("{Escape}");
  expect(screen.queryByText(/could not be shown/)).toBeNull();
  expect(screen.getAllByRole("option")).toHaveLength(4);
  await user.keyboard("{Enter}");
  await message("DEMO-2 could not be shown");
  await user.click(screen.getByRole("option", { name: /DEMO-4/ }));
  await message("DEMO-4 could not be shown");
  await user.click(screen.getByRole("option", { name: /DEMO-3/ }));
  await screen.findByRole("textbox", { name: "Add a comment" });
  expect(screen.queryByText(/could not be shown/)).toBeNull();
});

test("the other half goes on when an issue fails", async () => {
  breakIssue("4");
  const user = await renderApp();
  await user.keyboard("j{Shift>}{Enter}{/Shift}");
  await message("DEMO-4 could not be shown");
  await user.keyboard("k{Enter}");
  await screen.findByRole("article", { name: "DEMO-2" });
  screen.getByRole("heading", { name: "DEMO-4 could not be shown" });
});

test("saves an unsent text at once when its issue fails", async () => {
  const user = await openIssue();
  await user.click(screen.getByRole("textbox", { name: "Add a comment" }));
  await user.keyboard("Half a thought");
  breakIssue("2");
  await finishSync({ changed: { issues: ["2"] } });
  await message("DEMO-2 could not be shown");
  expect(Object.keys(backend.drafts)).toEqual(["comment 2"]);

  delete backend.contents["2"];
  await finishSync({ changed: { issues: ["2"] } });
  await user.click(retry());
  await screen.findByText("Half a thought");
});

test("an error outside of the pages keeps the tabs, unless the user leaves them", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}t{/Meta}");
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  backend.projects = [{ ...PROJECT, releases: BROKEN }];
  await finishSync({ changed: { projects: true } });

  await message("Something in Fettle went wrong");
  expect(document.activeElement).toBe(retry());
  backend.projects = [PROJECT];
  await user.keyboard("{Enter}");
  await screen.findAllByRole("option");
  // Nothing of it is lost.
  expect(screen.getAllByRole("tab")).toHaveLength(2);

  backend.projects = [{ ...PROJECT, releases: BROKEN }];
  await finishSync({ changed: { projects: true } });
  await message("Something in Fettle went wrong");
  backend.projects = [PROJECT];
  await user.click(screen.getByRole("button", { name: "Go to My issues" }));
  await screen.findAllByRole("option");
  screen.getByRole("heading", { name: "My issues" });
  expect(screen.queryAllByRole("tab")).toEqual([]);
});

test("does not reload while a text is only in this window", async () => {
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const user = await openIssue();
  backend.draftError = "The disk is full";
  await user.click(screen.getByRole("textbox", { name: "Add a comment" }));
  await user.keyboard("Half a thought");
  backend.projects = [{ ...PROJECT, releases: BROKEN }];
  await finishSync({ changed: { projects: true } });

  await message("Something in Fettle went wrong");
  await user.click(screen.getByRole("button", { name: "Reload Fettle" }));
  const alert = screen.getByRole("alert");
  await within(alert).findByText(/unfinished comment could not be saved: The disk is full/);
  expect(document.body.hasAttribute("inert")).toBe(false);
  expect(reload).not.toHaveBeenCalled();

  backend.draftError = undefined;
  await user.click(screen.getByRole("button", { name: "Reload Fettle" }));
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  // The real one brings a new document.
  document.body.toggleAttribute("inert", false);

  backend.projects = [PROJECT];
  await user.click(retry());
  await user.click(await screen.findByRole("option", { name: /DEMO-2/ }));
  await screen.findByText("Half a thought");
});

test("tries a broken window again only when the user asks", async () => {
  backend.projects = [{ ...PROJECT, releases: BROKEN }];
  render(<App />);
  await message("Something in Fettle went wrong");
  const { length } = backend.read;
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(backend.read).toHaveLength(length);
});

test("everything is read again when the sync cannot say what it has changed", async () => {
  await renderApp();
  backend.issues = ISSUES.map((issue) => ({ ...issue, summary: `${issue.summary} again` }));
  await finishSync({ changed: null });
  expect(await screen.findAllByRole("option", { name: / again/ })).toHaveLength(4);
});

test("a problem can be reported from everything that has failed", async () => {
  // The log does not take the same error twice in a minute.
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
  breakIssue("2");
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await message("DEMO-2 could not be shown");
  await breakList();
  await message("My issues could not be shown");
  expect(screen.getAllByRole("button", { name: "Report a problem" })).toHaveLength(2);

  backend.projects = [{ ...PROJECT, releases: BROKEN }];
  await finishSync({ changed: { projects: true } });
  await message("Something in Fettle went wrong");
  await user.click(screen.getByRole("button", { name: "Report a problem" }));
  await screen.findByDisplayValue("Fettle 0.1.0 (development)");
  expect(backend.windowErrors.map(({ part, name }) => [part, name])).toEqual([
    ["issue", "TypeError"],
    ["list", "TypeError"],
    ["window", "TypeError"],
  ]);
  // What Esc does in a real browser.
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
});
