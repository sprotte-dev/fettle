// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import * as commands from "../backend";
import type { FilterView, SavedFilter } from "../backend";
import { NO_FILTER } from "../shared/filter";
import { backend, finishSync, ISSUES, renderApp, SAM, SYNCED, useBackend } from "../testing";

useBackend();

const sidebar = () => screen.getByRole("navigation", { name: "Lists" });
const inSidebar = (name: string) => within(sidebar()).queryByRole("button", { name });
const issues = () => screen.queryAllByRole("option").length;

const saved = (id: number, name: string, view: Partial<FilterView> = {}): SavedFilter => ({
  id,
  name,
  view: {
    list: { kind: "mine" },
    filter: { ...NO_FILTER, text: "kettle" },
    arrangement: { sort: "updated", group: "status" },
    names: {},
    ...view,
  },
});

async function saveAs(user: UserEvent, name: string) {
  const field = await screen.findByLabelText("Name");
  await user.clear(field);
  await user.type(field, `${name}{Enter}`);
}

test("saves the filter of a list and opens it from the sidebar", async () => {
  const user = await renderApp();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  await user.keyboard("f");
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  await user.keyboard("kettle");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await saveAs(user, "Kettles");

  await screen.findByRole("heading", { name: "Kettles" });
  expect(backend.savedFilters[0].view).toEqual({
    list: { kind: "mine" },
    filter: { ...NO_FILTER, text: "kettle" },
    arrangement: { sort: "updated", group: "status" },
    names: {},
  });
  expect(issues()).toBe(2);
  expect(inSidebar("Kettles")!.getAttribute("aria-current")).toBe("page");
  expect(inSidebar("My issues")!.getAttribute("aria-current")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

test("keeps the filter name and dialog in place until the sidebar has refreshed", async () => {
  const user = await renderApp();
  await user.keyboard("fkettle{Meta>}s{/Meta}");
  let finish = () => {};
  const read = vi
    .spyOn(commands, "listSavedFilters")
    .mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(backend.savedFilters))),
    );
  onTestFinished(() => read.mockRestore());
  await saveAs(user, "Kettles");

  const dialog = screen.getByRole("dialog");
  const field = within(dialog).getByLabelText<HTMLInputElement>("Name");
  await user.type(field, " changed");
  expect(field.value).toBe("Kettles");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.getByRole("dialog")).toBe(dialog);

  await act(async () => finish());
  await screen.findByRole("heading", { name: "Kettles" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("shows exactly what was saved, whatever was changed since then", async () => {
  backend.savedFilters = [saved(1, "Kettles")];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kettles" }));
  await waitFor(() => expect(issues()).toBe(2));

  const text = screen.getByLabelText<HTMLInputElement>("Filter by text");
  await user.type(text, " whistle");
  await waitFor(() => expect(issues()).toBe(1));
  screen.getByRole("button", { name: "Save" });

  await user.click(inSidebar("Kettles")!);
  await waitFor(() => expect(issues()).toBe(2));

  await user.type(screen.getByLabelText("Filter by text"), " whistle{Enter}");
  await waitFor(() => expect(issues()).toBe(1));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(issues()).toBe(2));
  screen.getByRole("heading", { name: "Kettles" });
});

test("keeps a saved filter while issues open and close", async () => {
  backend.savedFilters = [saved(1, "Kettles")];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kettles" }));
  await user.keyboard("{Enter}");
  await screen.findByRole("article");
  await user.keyboard("{Escape}");

  screen.getByRole("heading", { name: "Kettles" });
  expect(issues()).toBe(2);
});

test("Escape restores the saved filter after a query without matches", async () => {
  backend.savedFilters = [saved(1, "Kettles")];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kettles" }));
  const text = screen.getByLabelText<HTMLInputElement>("Filter by text");
  await user.type(text, " coffee{Escape}{Escape}");
  expect(text.value).toBe("kettle");
  expect(issues()).toBe(2);
});

test("updates a saved filter, or saves another one under a new name", async () => {
  backend.savedFilters = [saved(1, "Kettles"), saved(2, "Tea")];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kettles" }));
  await user.click(screen.getByRole("option", { selected: true }));
  await screen.findByRole("article");
  await user.type(screen.getByLabelText("Filter by text"), " whistle");
  await user.keyboard("{Meta>}s{/Meta}");
  await screen.findByText("This replaces the saved filter.");
  await user.click(screen.getByRole("button", { name: "Update" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.savedFilters.find(({ id }) => id === 1)!.view.filter.text).toBe("kettle whistle");
  screen.getByRole("article");

  await user.type(screen.getByLabelText("Filter by text"), " not");
  await user.keyboard("{Meta>}s{/Meta}");
  await saveAs(user, "tea");
  await screen.findByText("Another filter has this name already.");
  await saveAs(user, "Silent kettles");
  await screen.findByRole("heading", { name: "Silent kettles" });
  expect(backend.savedFilters).toHaveLength(3);
});

test("renames and deletes a saved filter with the right mouse button", async () => {
  backend.savedFilters = [saved(1, "Kettles")];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kettles" }));

  fireEvent.contextMenu(inSidebar("Kettles")!);
  await user.click(screen.getByRole("menuitem", { name: "Rename" }));
  await saveAs(user, "Boilers");
  await screen.findByRole("heading", { name: "Boilers" });

  fireEvent.contextMenu(inSidebar("Boilers")!);
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  await user.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(inSidebar("Boilers")).toBeNull());
  screen.getByRole("heading", { name: "My issues" });
  expect(backend.savedFilters).toEqual([]);
});

test("finds saved filters with Cmd+K, also next to a list with the same name", async () => {
  backend.jiraFilters = [{ id: "7", name: "Kettles", isChosen: true }];
  backend.savedFilters = [saved(1, "Kettles")];
  const user = await renderApp();
  await screen.findAllByRole("button", { name: "Kettles" });
  await user.keyboard("{Meta>}k{/Meta}");
  await user.type(screen.getByRole("combobox"), "go kettles");
  const actions = screen.getByRole("listbox", { name: "Actions" });
  expect(within(actions).getAllByRole("option")).toHaveLength(2);
  await user.keyboard("{ArrowDown}{Enter}");

  await waitFor(() => expect(issues()).toBe(2));
  screen.getByRole("heading", { name: "Kettles" });
});

test("shows the name of a chosen person who is on no issue any more", async () => {
  backend.savedFilters = [
    saved(1, "Sam", {
      filter: { ...NO_FILTER, assignee: [SAM.id] },
      names: { [`assignee ${SAM.id}`]: SAM.name },
    }),
  ];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Sam" }));

  await screen.findByRole("button", { name: `Assignee ${SAM.name}` });
  await screen.findByText("No issue matches the filter");
});

test("keeps a filter on an unnamed list and hides filters on unknown lists", async () => {
  backend.projects = [{ id: "1", name: "", key: "KIT", isChosen: true, boards: [], releases: [] }];
  backend.savedFilters = [
    saved(1, "Kitchen", { list: { kind: "project", id: "1" } }),
    saved(2, "Missing", { list: { kind: "project", id: "2" } }),
    saved(3, "Future", { list: JSON.parse('{"kind":"future"}') }),
  ];
  await renderApp();
  await screen.findByRole("button", { name: "Kitchen" });
  expect(inSidebar("Missing")).toBeNull();
  expect(inSidebar("Future")).toBeNull();
});

test("hides a saved filter while its project is not chosen", async () => {
  const project = {
    id: "1",
    key: "KIT",
    name: "Kitchen",
    isChosen: true,
    boards: [],
    releases: [],
  };
  backend.projects = [project];
  backend.lists = { "project:1": ["2", "3"] };
  backend.savedFilters = [saved(1, "Kettles", { list: { kind: "project", id: "1" } })];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Kettles" }));
  await waitFor(() => expect(issues()).toBe(2));
  within(screen.getByRole("main")).getByText("Kitchen");

  backend.projects = [{ ...project, isChosen: false }];
  await finishSync({ changed: { projects: true } });
  await screen.findByRole("heading", { name: "My issues" });
  expect(inSidebar("Kettles")).toBeNull();

  backend.projects = [project];
  await finishSync({ changed: { projects: true } });
  await screen.findByRole("button", { name: "Kettles" });
});

test("saves the filter of a board", async () => {
  backend.projects = [
    {
      id: "1",
      key: "KIT",
      name: "Kitchen",
      isChosen: true,
      boards: [
        {
          id: "1",
          name: "Stove",
          projectId: "1",
          kind: "kanban",
          columns: null,
          sprints: [],
          swimlanes: null,
        },
      ],
      releases: [],
    },
  ];
  backend.boards = [
    {
      ...backend.projects[0].boards[0],
      columns: [{ name: "All", statusIds: ["1", "2", "3"] }],
    },
  ];
  backend.lists = { "board:1": ["1", "2", "3"] };
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Stove" }));
  await waitFor(() => expect(issues()).toBe(3));
  await user.keyboard("f");
  await user.keyboard("kettle");
  await user.keyboard("{Meta>}s{/Meta}");
  await saveAs(user, "Hot");

  await screen.findByRole("heading", { name: "Hot" });
  await waitFor(() => expect(issues()).toBe(2));
  expect(backend.savedFilters[0].view.list).toEqual({ kind: "board", id: "1" });
});

test.each([
  ["Choose projects", "chooseProject"],
  ["Choose Jira filters", "chooseFilter"],
] as const)("%s allows a retry after a save fails", async (name, command) => {
  const choice = { id: "1", name: "Kitchen", isChosen: false };
  backend.projects = [{ ...choice, key: "KIT", boards: [], releases: [] }];
  backend.jiraFilters = [choice];
  const choose = vi.spyOn(commands, command).mockRejectedValueOnce("Could not save.");
  onTestFinished(() => choose.mockRestore());
  const user = await renderApp();
  await user.click(within(sidebar()).getByRole("button", { name }));
  const dialog = within(screen.getByRole("dialog"));
  await user.click(await dialog.findByRole("option"));
  await dialog.findByText("Could not save.");
  await user.keyboard("{Enter}");
  expect(choose).toHaveBeenCalledTimes(1);
  await user.keyboard("kit{Enter}");
  await dialog.findByRole("option", { checked: true });
  expect(dialog.queryByRole("alert")).toBeNull();
});

test("chooses favourite filters from Jira, which become lists in their own order", async () => {
  backend.jiraFilters = [
    { id: "7", name: "Broken things", isChosen: false },
    { id: "8", name: "All tea", isChosen: true },
  ];
  backend.issues = [{ ...ISSUES[2], updated: "2026-12-02T10:00:00Z" }, ISSUES[1], ISSUES[0]];
  backend.lists = { "filter:7": ["2", "missing", "3"] };
  const user = await renderApp();
  await screen.findByRole("button", { name: "All tea" });
  await user.click(screen.getByRole("button", { name: "Choose Jira filters" }));
  const dialog = screen.getByRole("dialog", { name: "Choose Jira filters" });
  const options = within(dialog).getAllByRole("option");
  expect(options.map(({ textContent }) => textContent)).toEqual(["All tea✓", "Broken things"]);
  await user.click(options[1]);
  await within(dialog).findByText("Broken things", { selector: "[aria-checked=true] span" });
  fireEvent(dialog, new Event("cancel", { cancelable: true }));

  await user.click(screen.getByRole("button", { name: "Broken things" }));
  await waitFor(() => expect(issues()).toBe(2));
  expect(backend.read).toContain("filter:7");
  expect(screen.getAllByRole("option").map((row) => row.dataset.issue)).toEqual(["2", "3"]);
  // Without groups, because they would hide the order.
  expect(screen.queryByText("In Progress", { selector: ".group *, .group" })).toBeNull();
});

test("shows favourites that arrive after the picker opens and keeps chosen ones first", async () => {
  const user = await renderApp();
  await user.click(screen.getByRole("button", { name: "Choose Jira filters" }));
  const dialog = within(screen.getByRole("dialog"));
  await dialog.findByText(/You have no favourite filters/);
  backend.jiraFilters = [
    { id: "1", name: "Coffee", isChosen: false },
    { id: "2", name: "Tea", isChosen: true },
  ];
  await finishSync({ changed: { projects: true } });

  const names = () => dialog.getAllByRole("option").map(({ textContent }) => textContent);
  expect(names()).toEqual(["Tea✓", "Coffee"]);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(names()).toEqual(["Tea", "Coffee"]));
});

test("finds a renamed Jira filter when its saved name no longer matches", async () => {
  backend.jiraFilters = [{ id: "1", name: "Coffee", isChosen: true }];
  backend.foundFilters = [{ id: "1", name: "Tea", isChosen: true }];
  const user = await renderApp();
  await user.click(screen.getByRole("button", { name: "Choose Jira filters" }));
  const dialog = within(screen.getByRole("dialog"));
  await user.type(dialog.getByRole("combobox"), "tea");
  await dialog.findByRole("option", { name: /Tea/, checked: true });
  await user.keyboard("{Enter}");
  await dialog.findByRole("option", { name: /Tea/, checked: false });
  expect(backend.jiraFilters).toEqual([{ id: "1", name: "Tea", isChosen: false }]);
});

test("searches all filters in Jira", async () => {
  backend.foundFilters = [{ id: "9", name: "Kettles of others", isChosen: false }];
  const user = await renderApp();
  await user.keyboard("{Shift>}{Meta>}p{/Meta}{/Shift}");
  const dialog = await screen.findByRole("dialog", { name: "Choose Jira filters" });
  await within(dialog).findByText(/You have no favourite filters/);
  await user.type(within(dialog).getByRole("combobox"), "kettles");
  within(dialog).getByText("Searching all filters in Jira");
  await within(dialog).findByText("Kettles of others");
  await user.keyboard("{Enter}");

  await waitFor(() => expect(inSidebar("Kettles of others")).not.toBeNull());
});

test("choosing a filter that Jira has found moves nothing, so that the same key undoes it", async () => {
  backend.foundFilters = ["A", "B", "C"].map((id) => ({ id, name: `Tea ${id}`, isChosen: false }));
  const user = await renderApp();
  await user.keyboard("{Shift>}{Meta>}p{/Meta}{/Shift}");
  const dialog = await screen.findByRole("dialog", { name: "Choose Jira filters" });
  await user.type(within(dialog).getByRole("combobox"), "tea");
  await within(dialog).findByText("Tea C");
  const shown = () =>
    within(dialog)
      .getAllByRole("option")
      .map(({ textContent }) => textContent);

  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  await waitFor(() => expect(shown()).toEqual(["Tea A", "Tea B", "Tea C✓"]));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(shown()).toEqual(["Tea A", "Tea B", "Tea C"]));
  expect(backend.jiraFilters.some(({ isChosen }) => isChosen)).toBe(false);
});

test("a saved filter that is not shown does not block its name", async () => {
  const project = {
    id: "1",
    key: "KIT",
    name: "Kitchen",
    isChosen: false,
    boards: [],
    releases: [],
  };
  backend.projects = [project];
  backend.savedFilters = [saved(1, "Late", { list: { kind: "project", id: "1" } })];
  const user = await renderApp();
  await user.keyboard("fkettle{Meta>}s{/Meta}");
  await saveAs(user, "Late");

  await screen.findByRole("button", { name: "Late" });
  expect(backend.savedFilters).toHaveLength(2);
});

test("says why the filters in Jira cannot be searched", async () => {
  backend.jiraFilters = [{ id: "7", name: "Kettles", isChosen: false }];
  backend.foundFilters = new Error("You are offline.");
  const user = await renderApp();
  await user.keyboard("{Shift>}{Meta>}p{/Meta}{/Shift}");
  const dialog = await screen.findByRole("dialog", { name: "Choose Jira filters" });
  await user.type(within(dialog).getByRole("combobox"), "kett");

  await within(dialog).findByText("Jira could not be searched: You are offline.");
  within(dialog).getByRole("option", { name: "Kettles" });
});

test("explains a filter that is gone in Jira", async () => {
  const error = "This filter was deleted, or it is not shared with you any more.";
  backend.jiraFilters = [{ id: "7", name: "Old", isChosen: true }];
  backend.states = { "filter:7": { ...SYNCED, synced: null, error } };
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: /^Old ?This filter was deleted/ }));

  await screen.findByText("The issues could not be loaded");
  within(screen.getByRole("main")).getByText(error);
});

test("leaves the list of a filter that is not chosen any more", async () => {
  backend.jiraFilters = [{ id: "7", name: "Old", isChosen: true }];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: /^Old/ }));
  screen.getByRole("heading", { name: "Old" });
  backend.jiraFilters = [];
  await finishSync({ changed: { projects: true } });

  await screen.findByRole("heading", { name: "My issues" });
});
