// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../shell/App";
import {
  backend,
  finishSync,
  issue,
  ISSUES,
  renderApp,
  SAM,
  selected,
  STATUSES,
  SYNCED,
  useBackend,
} from "../testing";

useBackend();

test("groups issues by status with work in progress first", async () => {
  await renderApp();

  expect(shownIssues()).toEqual(["2", "4", "3", "1"]);
  expect(screen.getByText("In Progress").textContent).toBe("In Progress 2");
});

test("moves through the list by keyboard and stops at both ends", async () => {
  const user = await renderApp();
  expect(selected()).toContain("DEMO-2");

  await user.keyboard("{ArrowDown}j");
  expect(selected()).toContain("DEMO-3");
  await user.keyboard("{End}{ArrowDown}");
  expect(selected()).toContain("DEMO-1");
  await user.keyboard("{Home}k");
  expect(selected()).toContain("DEMO-2");
});

test("shows changes from a sync without losing the place in the list", async () => {
  const user = await renderApp();
  expect(selected()).toContain("DEMO-2");

  backend.issues = [issue(5, "Boil the water", "inProgress"), ...ISSUES];
  await finishSync({ changed: { issues: ["5"], lists: [{ kind: "mine" }] } });

  await screen.findByText("Boil the water");
  expect(selected()).toContain("DEMO-2");
  await user.keyboard("k");
  expect(selected()).toContain("DEMO-5");
});

test("reads a list again only when the sync names it", async () => {
  const user = await renderApp();
  await finishSync({ changed: { issues: ["9"], lists: [{ kind: "sprint" }] } });
  expect(backend.read).toEqual(["mine"]);

  await user.keyboard("{Meta>}2{/Meta}");
  await screen.findByText("No current sprint");
  await user.keyboard("{Meta>}1{/Meta}");
  await screen.findAllByRole("option");
  expect(backend.read).toEqual(["mine", "sprint"]);

  // A list that is not on the screen is read when the user comes back.
  await finishSync({ changed: { issues: [], lists: [{ kind: "sprint" }] } });
  expect(backend.read).toEqual(["mine", "sprint"]);
  await user.keyboard("{Meta>}2{/Meta}");
  await waitFor(() => expect(backend.read).toEqual(["mine", "sprint", "sprint"]));
});

test("selects the issue that takes the place of one that disappears", async () => {
  const user = await renderApp();
  await user.keyboard("j");
  expect(selected()).toContain("DEMO-4");

  backend.issues = ISSUES.filter(({ id }) => id !== "4");
  await finishSync({ changed: { issues: ["4"], lists: [{ kind: "mine" }] } });

  await waitFor(() => expect(selected()).toContain("DEMO-3"));
});

test("switches to the current sprint and back, keeping each selection", async () => {
  backend.issues = [
    ...ISSUES,
    { ...issue(6, "Fix the spout", "toDo"), isMine: false, assignee: null },
    { ...issue(7, "Warm the pot", "toDo"), isMine: false, assignee: { id: "a", name: "Alex Mug" } },
  ];
  backend.lists = { sprint: ["6", "7"] };
  const user = await renderApp();
  expect(screen.getAllByRole("option")).toHaveLength(4);
  await user.keyboard("j");

  await user.keyboard("{Meta>}2{/Meta}");
  await screen.findByText("Fix the spout");
  await user.keyboard("j");
  expect(screen.getAllByRole("option")).toHaveLength(2);
  expect(selected()).toContain("Alex Mug");
  await user.keyboard("{Meta>}1{/Meta}");
  expect(selected()).toContain("DEMO-4");
  await user.keyboard("{Meta>}2{/Meta}");
  expect(selected()).toContain("DEMO-7");
});

test("comes back to where the list was scrolled to", async () => {
  backend.issues = Array.from({ length: 200 }, (_, index) => issue(index + 1, "Tea", "toDo"));
  const user = await renderApp();
  const list = () => screen.getByRole("listbox");
  fireEvent.scroll(list(), { target: { scrollTop: 3200 } });

  await user.keyboard("{Meta>}2{/Meta}");
  await screen.findByText("No current sprint");
  await user.keyboard("{Meta>}1{/Meta}");

  await waitFor(() => within(list()).getAllByText(/^DEMO-1\d\d$/));
});

test("explains why there are no issues", async () => {
  backend.issues = [];
  backend.status = { lastSync: null, error: null };
  render(<App />);
  await screen.findByText("Loading issues");

  backend.status = { lastSync: null, error: "You are not logged in." };
  await finishSync({ status: backend.status });
  await screen.findByRole("heading", { name: "No issues yet" });

  backend.status = { lastSync: "2026-12-01T10:00:00Z", error: null };
  await finishSync({ changed: { issues: [], lists: [{ kind: "mine" }] } });
  await screen.findByText("Nothing assigned to you");
});

test("says why a list could not be loaded, also when it still shows issues", async () => {
  backend.states = { mine: { ...SYNCED, error: "Jira is busy" } };
  const user = await renderApp();

  const [header] = screen.getAllByRole("banner");
  within(header).getByRole("img", { name: "Jira is busy" });
  await user.keyboard("p");
  await screen.findByRole("dialog", { name: "Change priority of DEMO-2" });
});

test("shows issues that the CLI fetched when the window gets focus", async () => {
  backend.issues = [];
  render(<App />);
  await screen.findByText("Nothing assigned to you");

  backend.issues = ISSUES;
  fireEvent.focus(window);

  expect(await screen.findAllByRole("option")).toHaveLength(4);
});

test("shows why the issues could not be read", async () => {
  backend.issues = new Error("The local database could not be used");
  render(<App />);

  await screen.findByText("The local database could not be used");
});

test("ignores issue shortcuts while a local read error hides the list", async () => {
  const user = await renderApp();
  backend.issues = new Error("Cannot read list");
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  await screen.findByText("Your issues could not be loaded");
  backend.issues = ISSUES;

  await user.keyboard("jp");
  expect(screen.queryByRole("dialog")).toBeNull();
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  expect(selected()).toContain("DEMO-2");
});

test("changes a field with a click in the row, without opening the issue", async () => {
  backend.lists = { sprint: ["3"] };
  const user = await renderApp();
  await user.keyboard("{Meta>}2{/Meta}");
  await waitFor(() => expect(selected()).toContain("DEMO-3"));

  await user.click(screen.getByText("Demo Person"));
  await user.click(await screen.findByText("Sam Potter"));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toEqual([["3", { field: "assignee", value: SAM }]]);
  expect(selected()).toContain("Sam Potter");
  expect(screen.queryByRole("article")).toBeNull();
});

test("changes the clicked issue from its right-click menu, not the selected one", async () => {
  const user = await renderApp();

  await user.pointer({ target: screen.getByText("Descale the kettle"), keys: "[MouseRight]" });
  const menu = screen.getByRole("menu", { name: "DEMO-3" });
  const names = within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
  expect(names).toEqual([
    "Open ↵",
    "Full view Z",
    "Open in new tab ⌘↵",
    "Open side by side ⇧↵",
    "Change status S",
    "Assign A",
    "Change priority P",
    "Change labels L",
    "Change due date D",
    "Change parent ⇧P",
    "Change another field ⇧F",
    "Watch or stop watching ⇧S",
    "Copy key Y",
    "Copy link ⇧Y",
    "Copy branch name ⇧B",
    "Open in Jira O",
  ]);
  await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");

  await screen.findByRole("dialog", { name: "Change status of DEMO-3" });
  await user.click(await screen.findByRole("option", { name: "In Progress" }));
  await waitFor(() =>
    expect(backend.requests).toEqual([["3", { field: "status", value: STATUSES[1] }]]),
  );
  expect(selected()).toContain("DEMO-2");
});

test("offers no priority to choose while it is not known", async () => {
  backend.issues = [{ ...ISSUES[1], priority: null, isComplete: false }];
  const user = await renderApp();

  await user.keyboard("p");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.pointer({ target: screen.getByRole("option"), keys: "[MouseRight]" });
  expect(screen.queryByRole("menuitem", { name: /priority/ })).toBeNull();
});

test("filters with F and clears the filter with Escape", async () => {
  const user = await renderApp();

  await user.keyboard("f");
  await user.keyboard("kettle");
  expect(screen.getAllByRole("option")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Status" }));
  await user.keyboard("to do{Enter}");
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));

  expect(screen.getAllByRole("option")).toHaveLength(1);
  expect(selected()).toContain("DEMO-3");
  screen.getByRole("button", { name: "Status To Do" });

  // The filter is still there after a look at another list.
  await user.keyboard("{Meta>}2{/Meta}");
  await screen.findByText("No current sprint");
  await user.keyboard("{Meta>}1{/Meta}");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await user.keyboard("{Escape}");
  expect(screen.getAllByRole("option")).toHaveLength(4);
  expect(screen.queryByRole("search")).toBeNull();
});

test("says when the filter hides everything", async () => {
  const user = await renderApp();

  await user.keyboard("f");
  await user.keyboard("coffee");
  await screen.findByText("No issue matches the filter");
  await user.click(screen.getByRole("button", { name: "Clear" }));

  expect(screen.getAllByRole("option")).toHaveLength(4);
});

test.each(["Escape", "Enter", "ArrowDown"])(
  "leaves a filter without matches with %s",
  async (key) => {
    const user = await renderApp();
    await user.keyboard(`fcoffee{${key}}`);
    screen.getByText("No issue matches the filter");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("search")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("listbox"));
  },
);

test("previews the selected issue with Space and follows the selection", async () => {
  const user = await renderApp();

  await user.keyboard(" ");
  await screen.findByRole("complementary", { name: "Preview of DEMO-2" });
  await screen.findByText("Description 2");
  await user.keyboard("j");
  await screen.findByRole("complementary", { name: "Preview of DEMO-4" });
  await user.keyboard("{Escape}");

  expect(screen.queryByRole("complementary")).toBeNull();
});

test("keeps the selected issue in sight when the filter changes", async () => {
  const names = (index: number) => (index === 150 ? "Kettle" : "Tea");
  backend.issues = Array.from({ length: 200 }, (_, i) => issue(i + 1, names(i + 1), "toDo"));
  const user = await renderApp();

  await user.keyboard("f");
  await user.keyboard("kettle");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await user.keyboard("{Escape}{Escape}");
  expect(screen.queryByRole("search")).toBeNull();

  await waitFor(() => expect(selected()).toContain("DEMO-150"));
});

/** The visible issues, by the number in their key. */
const shownIssues = () =>
  screen.getAllByRole("option").map((row) => row.textContent?.match(/DEMO-(\d+)/)?.[1]);

test("sorts and groups by keyboard and remembers it for each list", async () => {
  backend.issues = [
    { ...ISSUES[0], due: "2027-01-20", priority: { id: "3", name: "Low" } },
    { ...ISSUES[1], due: null, priority: null },
    { ...ISSUES[2], due: "2027-01-05", priority: { id: "1", name: "Highest" } },
  ];
  const user = await renderApp();

  await user.keyboard("v");
  await user.keyboard("due{Enter}");
  const input = screen.getByRole("combobox");
  await user.clear(input);
  await user.keyboard("none{Enter}");
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(shownIssues()).toEqual(["3", "1", "2"]);
  expect(selected()).toContain("DEMO-3");
  expect(selected()).toContain("5 Jan");
  expect(screen.queryByText("To Do")).toBeNull();

  // Another list keeps its own order, also after a restart.
  await user.keyboard("{Meta>}3{/Meta}");
  await screen.findByText("Nothing opened yet");
  await user.keyboard("v");
  expect(screen.getByRole("option", { name: /Last opened/ }).ariaChecked).toBe("true");
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  cleanup();
  await renderApp();
  expect(shownIssues()).toEqual(["3", "1", "2"]);
});

test("groups by priority with the mouse, the highest first", async () => {
  backend.issues = [
    { ...ISSUES[0], priority: { id: "3", name: "Low" } },
    { ...ISSUES[1], priority: null },
    { ...ISSUES[2], priority: { id: "1", name: "Highest" } },
  ];
  const user = await renderApp();

  await user.click(screen.getByRole("button", { name: "Sort and group" }));
  const groupings = within(screen.getByRole("group", { name: "Group by" }));
  await user.click(groupings.getByRole("option", { name: "Priority" }));
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));

  expect(shownIssues()).toEqual(["3", "1", "2"]);
  screen.getByText("No priority");
});

test("previews the issue under the mouse until something else happens", async () => {
  const user = await renderApp();
  const row = (text: string) => within(screen.getByRole("listbox")).getByText(text);
  const hover = (text: string, screenX: number) =>
    fireEvent.pointerMove(row(text), { screenX, screenY: 1 });
  const preview = (key: string) =>
    screen.findByRole("complementary", { name: `Preview of ${key}` });

  hover("Descale the kettle", 1);
  await preview("DEMO-3");
  expect(selected()).toContain("DEMO-2");
  await user.keyboard("j");
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(selected()).toContain("DEMO-4");

  // The list has moved under a mouse that rests.
  hover("Order more tea", 1);
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
  expect(screen.queryByRole("complementary")).toBeNull();

  hover("Order more tea", 2);
  await preview("DEMO-1");
  await user.pointer({ target: row("Order more tea"), keys: "[MouseRight]" });
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("closes the preview when a sync removes the issue from under the mouse", async () => {
  const lines = Array.from({ length: 100 }, (_, index) => issue(100 + index, "New", "inProgress"));
  await renderApp();
  fireEvent.pointerMove(screen.getByText("Descale the kettle"), { screenX: 5, screenY: 5 });
  await screen.findByRole("complementary", { name: "Preview of DEMO-3" });

  // It is still in the list, but too far down to be on the screen.
  backend.issues = [...lines, ...ISSUES];
  await finishSync({ changed: { lists: [{ kind: "mine" }] } });
  expect(screen.queryByText("Descale the kettle")).toBeNull();
  expect(screen.queryByRole("complementary")).toBeNull();
});

test("offers priorities in the filter in the order of the site", async () => {
  backend.priorities = [
    { id: "9", name: "Urgent" },
    { id: "1", name: "Normal" },
  ];
  backend.issues = ISSUES.map((issue, index) => ({
    ...issue,
    priority: backend.priorities[index % 2],
  }));
  const user = await renderApp();
  await user.keyboard("f");
  await user.click(screen.getByRole("button", { name: "Priority" }));
  const options = within(screen.getByRole("dialog")).getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual(["Urgent", "Normal"]);
});

test("comes back to a list sorted by priority where it was left", async () => {
  // The order of the site is not the order of the IDs.
  backend.priorities = [
    { id: "9", name: "Urgent" },
    { id: "1", name: "Normal" },
  ];
  localStorage.setItem("arrangement:mine", JSON.stringify({ sort: "priority", group: "none" }));
  backend.issues = Array.from({ length: 100 }, (_, index) => ({
    ...issue(100 + index, "Row", "toDo"),
    priority: backend.priorities[index < 50 ? 1 : 0],
  }));
  const user = await renderApp();
  expect(selected()).toContain("DEMO-150");
  await user.keyboard("jj");
  const list = screen.getByRole("listbox");
  list.scrollTop = 1600;
  fireEvent.scroll(list);

  await user.keyboard("{Meta>}3{/Meta}");
  await screen.findByText("Nothing opened yet");
  await user.keyboard("{Meta>}1{/Meta}");
  await screen.findAllByRole("option");
  expect(screen.getByRole("listbox").scrollTop).toBe(1600);
});

test("keeps the selection when the current order is chosen again", async () => {
  const user = await renderApp();
  await user.keyboard("jv");
  await user.keyboard("last update{Enter}");
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(selected()).toContain("DEMO-4");
});

test("says when a list is shortened", async () => {
  backend.states = { mine: { ...SYNCED, isShortened: true } };
  await renderApp();

  screen.getByText("Only the 4 newest issues");
});

test("still names a chosen person who has no issue any more", async () => {
  backend.issues = [{ ...ISSUES[1], assignee: SAM }, ISSUES[2]];
  const user = await renderApp();
  await user.keyboard("f");
  await user.click(screen.getByRole("button", { name: "Assignee" }));
  await user.keyboard("sam{Enter}");
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));

  backend.issues = [ISSUES[1], ISSUES[2]];
  await finishSync({ changed: { issues: ["2"], lists: [{ kind: "mine" }] } });

  await screen.findByText("No issue matches the filter");
  await user.click(screen.getByRole("button", { name: "Assignee Sam Potter" }));
  await user.keyboard("sam{Enter}");
  screen.getByRole("button", { name: "Assignee" });
});
