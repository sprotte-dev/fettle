// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { Choice, Content, Edit, FieldType, FormField, Status, Transition } from "../backend";
import { saveEdit } from "../shared/saved";
import {
  backend,
  EMPTY_CONTENT,
  finishSync,
  ISSUES,
  makeRelease,
  renderApp,
  SAM,
  selected,
  useBackend,
} from "../testing";

useBackend();

// On the screen, the issues are in the order 2, 4, 3, 1.

const formField = (id: string, name: string, type: FieldType): FormField => ({
  id,
  name,
  type,
  isRequired: false,
});
const COMPONENTS = formField("components", "Components", "components");
const VERSIONS = formField("fixVersions", "Fix versions", "versions");
const choice = (name: string): Choice => ({ id: name, name });

const contentWith = (form: FormField[], values: Record<string, Choice[]> = {}): Content => ({
  ...EMPTY_CONTENT,
  form: { fields: form, canEdit: true, isGeneral: false },
  fields: form.flatMap(({ id, name, type }) =>
    values[id] ? [{ id, name, type, value: { kind: "choices", content: values[id] } }] : [],
  ),
});

beforeEach(() => {
  for (const { id } of ISSUES) backend.contents[id] = contentWith([COMPONENTS, VERSIONS]);
});

const ticked = () =>
  screen
    .queryAllByRole("option", { checked: true })
    .map((row) => row.getAttribute("data-issue"))
    .join("");
const bar = () => within(screen.getByRole("group", { name: "Selected issues" }));
const row = (id: string) =>
  screen.getAllByRole("option").find((row) => row.getAttribute("data-issue") === id)!;
const box = (id: string) => row(id).querySelector(".tick")!;
const entry = (name: string) => screen.findByRole("option", { name: new RegExp(`^${name}`) });
/** What Esc does in a dialog. */
const closeDialog = () => fireEvent(screen.getByRole("dialog"), new Event("cancel"));
const edits = () => backend.requests as [string, Edit][];

test("selects with the mouse and the keyboard, one by one and as a range", async () => {
  const user = await renderApp();
  expect(screen.queryByRole("group", { name: "Selected issues" })).toBeNull();

  await user.click(box("4"));
  expect(ticked()).toBe("4");
  expect(selected()).toContain("DEMO-4");
  // It opens nothing.
  expect(screen.queryByRole("textbox", { name: "Add a comment" })).toBeNull();
  await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowUp}{/Shift}");
  expect(ticked()).toBe("43");
  await user.keyboard("{End}t");
  expect(ticked()).toBe("431");
  bar().getByText("3 selected");

  await user.keyboard("{Escape}{Home}");
  expect(ticked()).toBe("");
  fireEvent.click(row("2"), { shiftKey: true });
  expect(ticked()).toBe("2");
  fireEvent.click(row("3"), { shiftKey: true });
  expect(ticked()).toBe("243");
  await user.keyboard("{Meta>}a{/Meta}");
  expect(ticked()).toBe("2431");
});

test("shows the list again after clearing the selection", async () => {
  const user = await renderApp();
  const clearWith = (keys: string) => () => user.keyboard(keys);
  const ways = [
    { select: "t", clear: clearWith("{Escape}") },
    { select: "t", clear: clearWith("t") },
    { select: "{Meta>}a{/Meta}", clear: clearWith("{Escape}") },
    { select: "t", clear: () => user.click(bar().getByRole("button", { name: /^Clear/ })) },
  ];
  for (const { select, clear } of ways) {
    await user.keyboard(select);
    bar();
    await clear();
    expect(screen.queryByRole("group", { name: "Selected issues" })).toBeNull();
    expect(screen.getAllByRole("option")).toHaveLength(4);
  }
});

test("assigns all selected issues and keeps those selected that leave the list", async () => {
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}a");
  await screen.findByRole("dialog", { name: "Assign 2 issues" });
  await user.click(await entry("Sam Potter"));

  const value = { field: "assignee", value: SAM };
  expect(edits()).toEqual([
    ["2", value],
    ["4", value],
  ]);
  expect(backend.before[0]).toEqual({ field: "assignee", value: ISSUES[1].assignee });
  await bar().findByRole("button", { name: "2 no longer shown here" });
  bar().getByText("2 selected");
  expect(backend.selected).toEqual(["2", "4"]);

  // The next change is for the same issues, and for those that the user adds.
  await user.keyboard("tp");
  await screen.findByRole("dialog", { name: "Change priority of 3 issues" });
  await user.click(await entry("Low"));
  expect(edits().slice(2)).toHaveLength(3);

  await user.click(bar().getByRole("button", { name: "2 no longer shown here" }));
  await user.click(await entry("DEMO-2"));
  closeDialog();
  bar().getByText("2 selected");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(backend.selected).toEqual([]));
});

test("only changes the issues that need it", async () => {
  backend.issues = ISSUES.map((issue) => (issue.id === "4" ? { ...issue, assignee: SAM } : issue));
  backend.lists.recent = ["2", "4"];
  const user = await renderApp();
  await user.keyboard("{Meta>}3{/Meta}");
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
  await user.keyboard("{Meta>}a{/Meta}a");
  expect((await entry("Sam Potter")).textContent).toContain("1 of 2");
  await user.click(await entry("Sam Potter"));
  expect(edits()).toEqual([["2", { field: "assignee", value: SAM }]]);
});

test("shows which labels all have and which only some, and changes nothing else", async () => {
  const labels: Record<string, string[]> = { "2": ["hot", "urgent"], "4": ["hot"] };
  backend.issues = ISSUES.map((issue) => ({ ...issue, labels: labels[issue.id] ?? [] }));
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}l");
  await screen.findByRole("dialog", { name: "Change labels of 2 issues" });
  expect((await entry("hot")).getAttribute("aria-checked")).toBe("true");
  expect((await entry("urgent")).getAttribute("aria-checked")).toBe("mixed");
  expect((await entry("urgent")).textContent).toContain("1 of 2");

  const edit = (added: string[], removed: string[]) => ({
    field: "labels",
    value: { added, removed },
  });
  await user.click(await entry("urgent"));
  expect(edits().splice(0)).toEqual([["4", edit(["urgent"], [])]]);
  expect((await entry("urgent")).getAttribute("aria-checked")).toBe("true");
  await user.click(await entry("hot"));
  expect(edits().splice(0)).toEqual([
    ["2", edit([], ["hot"])],
    ["4", edit([], ["hot"])],
  ]);
  await user.keyboard("fresh{Enter}");
  expect(edits()).toHaveLength(2);
});

test("removes what only some have with Shift and Enter", async () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, labels: issue.id === "4" ? ["old"] : [] }));
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}l");
  await entry("old");
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  const value = { added: [], removed: ["old"] };
  expect(edits()).toEqual([["4", { field: "labels", value }]]);
});

test("adds a component to all issues that have the field and names the others", async () => {
  backend.options.components = [choice("Lid"), choice("Spout")];
  backend.contents["2"] = contentWith([COMPONENTS], { components: [choice("Lid")] });
  backend.contents["3"] = contentWith([]);
  const user = await renderApp();
  await user.keyboard("{Meta>}a{/Meta}{Shift>}f{/Shift}");
  await screen.findByRole("dialog", { name: "Change a field of 4 issues" });
  expect((await entry("Components")).textContent).toContain("3 of 4");
  await user.click(await entry("Components"));

  await screen.findByRole("dialog", { name: "Change Components of 3 issues" });
  await screen.findByText("Components cannot change in DEMO-3.");
  await user.click(await entry("Spout"));
  expect(edits().map(([id]) => id)).toEqual(["2", "4", "1"]);
  const value = { ...COMPONENTS, added: [choice("Spout")], removed: [] };
  expect(edits()[0][1]).toMatchObject({
    field: "entries",
    value: { id: value.id, added: value.added, removed: [] },
  });
});

test("offers only what fits in every project, whatever its name is", async () => {
  backend.issues = ISSUES.map((issue) =>
    issue.id === "4" ? { ...issue, key: "SHOP-4", project: null } : issue,
  );
  backend.contents["2"] = contentWith([COMPONENTS], {
    components: [{ id: "demo-lid", name: "Lid" }],
  });
  backend.options["2/components"] = [{ id: "demo-lid", name: "Lid" }, choice("Handle")];
  backend.options["4/components"] = [{ id: "shop-lid", name: "Lid" }, choice("Spout")];
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}f{/Shift}");
  await user.click(await entry("Components"));
  await screen.findByText("Only what all 2 projects have can be added.");
  await entry("Lid");
  for (const name of [/^Handle/, /^Spout/])
    expect(screen.queryByRole("option", { name })).toBeNull();
  await user.click(await entry("Lid"));
  await screen.findByText(/Not all of these issues can get Lid/);
  expect(edits()).toEqual([]);
  closeDialog();

  // Both are called the same and are not.
  backend.contents["4"] = contentWith([COMPONENTS], {
    components: [{ id: "shop-lid", name: "Lid" }],
  });
  await user.keyboard("{Shift>}f{/Shift}");
  await user.click(await entry("Components"));
  await entry("Lid ?DEMO ?1 of 2");
  await entry("Lid ?SHOP ?1 of 2");
});

test("does not take the last value of a required field", async () => {
  const required = { ...COMPONENTS, isRequired: true };
  backend.options.components = [choice("Lid"), choice("Spout")];
  backend.contents["2"] = contentWith([required], { components: [choice("Lid")] });
  backend.contents["4"] = contentWith([required], { components: [choice("Lid"), choice("Spout")] });
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}f{/Shift}");
  await user.click(await entry("Components"));
  await user.click(await entry("Lid"));
  await screen.findByText(/Jira requires a value for Components. DEMO-2 would have none/);
  expect(edits()).toEqual([]);
});

test("asks Jira for values that Fettle does not know, and says so without a connection", async () => {
  backend.options.components = [choice("Lid"), choice("Spout")];
  backend.contents["2"] = contentWith([COMPONENTS], { components: [choice("Lid")] });
  backend.unknownValues.add("2");
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}f{/Shift}");
  await user.click(await entry("Components"));
  await waitFor(async () => expect((await entry("Lid")).textContent).toContain("1 of 2"));
  closeDialog();

  backend.jira = new Error("No connection");
  await user.keyboard("{Shift>}f{/Shift}");
  await user.click(await entry("Components"));
  await screen.findByText("Nobody knows what DEMO-2 has. No connection");
  // Adding something needs no answer.
  await user.click(await entry("Spout"));
  expect(edits().map(([id]) => id)).toEqual(["2", "4"]);
});

test("still removes what issues have while Jira cannot say what there is", async () => {
  backend.onFindOptions = () => {
    throw "No connection";
  };
  backend.contents["2"] = contentWith([COMPONENTS], { components: [choice("Lid")] });
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}f{/Shift}");
  await user.click(await entry("Components"));
  await screen.findByText("Nothing can be added now. No connection");
  await entry("Lid");
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  expect(edits().map(([id]) => id)).toEqual(["2"]);
});

test("leaves out issues whose form cannot be loaded, and asks for one at a time", async () => {
  backend.loadError = "No connection";
  backend.notLoaded = new Set(["2"]);
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}f{/Shift}");
  await user.click(await entry("Components"));
  await screen.findByRole("dialog", { name: "Change Components of 1 issue" });
  await screen.findByText(/Not loaded yet: DEMO-2/);
});

test("hidden issues stay as they are, and the list says how many", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}a{/Meta}f");
  await user.type(screen.getByRole("textbox", { name: /Filter/ }), "kettle");
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
  bar().getByText("2 selected");
  bar().getByText("2 hidden, stay unchanged");
  await user.click(bar().getByRole("button", { name: "Change priority" }));
  await user.click(await entry("Low"));
  expect(edits().map(([id]) => id)).toEqual(["2", "3"]);

  // Like the other half of the window does with an open issue.
  await act(() => saveEdit("me example.atlassian.net", "4", { field: "priority", value: null }));
  bar().getByText("2 selected");
  bar().getByText("2 hidden, stay unchanged");
});

test("changes nothing while everything selected is hidden", async () => {
  const user = await renderApp();
  await user.keyboard("{ArrowDown}tf");
  await user.type(screen.getByRole("textbox", { name: /Filter/ }), "kettle{Enter}");
  await waitFor(() => bar().getByText("1 hidden, stays unchanged"));
  for (const key of ["x", "p", "{Shift>}f{/Shift}"]) {
    await user.keyboard(key);
    await screen.findByText(
      "All selected issues are hidden here. Clear the selection with Esc first.",
    );
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(edits()).toEqual([]);
});

test("says that an action is only for one issue instead of picking one", async () => {
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
  for (const key of ["d", "x", "{Shift>}p{/Shift}", "{Shift>}s{/Shift}"]) {
    await user.keyboard(key);
    await screen.findByText(/works for one issue at a time. Clear the selection with Esc first/);
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(edits()).toEqual([]);

  // It is not one of the selected ones.
  await user.click(row("3").querySelector("[data-field=status]")!);
  await screen.findByRole("dialog", { name: /DEMO-3/ });
});

test("the menu of a selected issue says what is for all of them", async () => {
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
  fireEvent.contextMenu(row("4"));
  const menu = within(await screen.findByRole("menu"));
  menu.getByRole("heading", { name: "2 issues" });
  menu.getByRole("heading", { name: "DEMO-4" });
  expect(menu.queryByRole("menuitem", { name: /Change due date/ })).toBeNull();
  await user.click(menu.getByRole("menuitem", { name: /Assign/ }));
  await screen.findByRole("dialog", { name: "Assign 2 issues" });
  closeDialog();

  fireEvent.contextMenu(row("1"));
  const other = within(await screen.findByRole("menu"));
  expect(other.queryByRole("heading")).toBeNull();
  await user.click(other.getByRole("menuitem", { name: /Assign/ }));
  await screen.findByRole("dialog", { name: "Assign DEMO-1" });
});

test("the selection survives a sync and ends with the list", async () => {
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
  backend.issues = ISSUES.filter(({ id }) => id !== "4");
  await finishSync({ changed: { issues: ["4"], lists: [{ kind: "mine" }] } });
  await waitFor(() => expect(ticked()).toBe("2"));
  bar().getByText("1 selected");

  await user.keyboard("{Meta>}3{/Meta}");
  await screen.findByText("Nothing opened yet");
  await user.keyboard("{Meta>}1{/Meta}");
  await screen.findAllByRole("option");
  expect(ticked()).toBe("");
});

test("an open picker changes nothing that a sync has hidden since then", async () => {
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}p");
  await entry("Low");
  backend.issues = ISSUES.filter(({ id }) => id !== "4");
  await finishSync({ changed: { issues: ["4"], lists: [{ kind: "mine" }] } });
  await user.click(await entry("Low"));
  await screen.findByText(/the list does not show DEMO-4 any more/);
  closeDialog();

  // Only one is left.
  await user.keyboard("p");
  await screen.findByRole("dialog", { name: "Change priority of DEMO-2" });
  backend.issues = ISSUES.filter(({ id }) => id !== "4" && id !== "2");
  await finishSync({ changed: { issues: ["2"], lists: [{ kind: "mine" }] } });
  await screen.findByText("Nothing has changed: the list does not show DEMO-2 any more.");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(edits()).toEqual([]);
});

test("shows why no issue has changed", async () => {
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}l");
  backend.onSave = () => {
    throw "The disk is full";
  };
  await user.click(await entry("kitchen"));
  await screen.findByText("The disk is full");
  await user.keyboard("k");
  expect((await entry("kitchen")).getAttribute("aria-checked")).toBe("false");
});

/** Opens the page of a release with all four issues. */
async function openRelease(user: UserEvent) {
  const sidebar = within(screen.getByRole("navigation", { name: "Lists" }));
  await user.click(await sidebar.findByRole("button", { name: /^Releases/ }));
  await user.click(await screen.findByRole("button", { name: /^Winter/ }));
  await screen.findByRole("region", { name: "About Winter" });
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(4));
}

test("moves issues to another release in one step", async () => {
  const releases = ["Winter", "Spring"].map((name) => makeRelease(name));
  backend.projects = [{ id: "1", key: "DEMO", name: "Demo", isChosen: true, boards: [], releases }];
  backend.lists["release:Winter"] = ISSUES.map(({ id }) => id);
  backend.contents["3"] = contentWith([]);
  const user = await renderApp();
  await openRelease(user);
  await user.keyboard("{Meta>}a{/Meta}");
  await user.click(bar().getByRole("button", { name: "Move to another release" }));
  await screen.findByRole("dialog", { name: "Move 3 issues from Winter" });
  await screen.findByText("Fix versions cannot change in DEMO-3.");
  expect(screen.queryByRole("option", { name: "Winter" })).toBeNull();
  await user.click(await entry("Spring"));

  await screen.findByText("Moved 3 issues to Spring");
  const value = {
    id: "fixVersions",
    name: "Fix versions",
    type: "versions",
    added: [choice("Spring")],
    removed: [choice("Winter")],
  };
  expect(edits()).toEqual(["2", "4", "1"].map((id) => [id, { field: "entries", value }]));
  bar().getByText("4 selected");
  bar().getByRole("button", { name: "3 no longer shown here" });

  // Those that are gone already cannot move again.
  await user.keyboard("{Shift>}v{/Shift}");
  await screen.findByText(/3 selected issues are not in it/);
});

const to = (status: Status, changes: Partial<Transition> = {}): Transition => ({
  to: status,
  needsInput: false,
  resolutions: [],
  fields: [],
  optional: [],
  hasUnknownForm: false,
  ...changes,
});
const named = (name: string) => backend.transitions.find(({ to }) => to.name === name)!.to;
/** The list behind the picker has rows with the same names. */
const status = async (name: string) =>
  within(await screen.findByRole("dialog")).findByRole("option", { name: new RegExp(`^${name}`) });
const FIXED = { id: "1", name: "Fixed" };
const WONT_DO = { id: "2", name: "Won't do" };
/** Fettle cannot fill it in. */
const CHECKLIST = { ...formField("customfield_6", "Checklist", "other"), isRequired: true };

test("changes the status of all selected issues that do not have it yet", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}a{/Meta}s");
  await screen.findByRole("dialog", { name: "Change status of 4 issues" });
  const open = named("To Do");
  await user.click(await status("To Do"));
  const others = ISSUES.filter(({ status }) => status.id !== open.id).map(({ id }) => id);
  await waitFor(() => expect(edits()).toHaveLength(others.length));
  expect(
    edits()
      .map(([id]) => id)
      .toSorted(),
  ).toEqual(others.toSorted());
  for (const [, edit] of edits()) expect(edit).toEqual({ field: "status", value: open });
  const before = ISSUES.find(({ id }) => id === edits()[0][0])!.status;
  expect(backend.before[0]).toEqual({ field: "status", value: before });
});

test("asks once for a resolution that all issues can get", async () => {
  const done = named("Done");
  backend.transitionsOf["2"] = [to(done, { resolutions: [FIXED, WONT_DO] })];
  backend.transitionsOf["4"] = [to(done, { resolutions: [{ id: "3", name: "Fixed" }, WONT_DO] })];
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}s");
  await user.click(await status("Done"));
  await screen.findByRole("dialog", { name: "Resolution for 2 issues in Done" });
  expect(screen.queryByRole("option", { name: "Fixed" })).toBeNull();
  await user.click(await entry("Won't do"));
  const edit = { field: "status", value: { ...done, resolution: WONT_DO } };
  await waitFor(() =>
    expect(edits()).toEqual([
      ["2", edit],
      ["4", edit],
    ]),
  );
});

test("says before the change which issues cannot get the status", async () => {
  const done = named("Done");
  backend.transitionsOf["4"] = [];
  backend.transitionsOf["3"] = [to(done, { needsInput: true, fields: [CHECKLIST] })];
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}s");
  expect((await status("Done")).textContent).toContain("2 of 3 cannot");
  await user.click(await status("Done"));
  const dialog = await screen.findByRole("dialog", { name: "Change 1 issue to Done" });
  expect(dialog.textContent).toContain("2 issues stay as they are.");
  expect(dialog.textContent).toContain("Jira does not allow it for DEMO-4.");
  expect(dialog.textContent).toContain("Jira asks for more than Fettle can fill in: DEMO-3.");
  expect(edits()).toEqual([]);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(edits()).toEqual([["2", { field: "status", value: done }]]));
  bar().getByText("3 selected");
});

test("asks for required fields once and only sends them where they are missing", async () => {
  const done = named("Done");
  const notes = { ...formField("customfield_8", "Notes", "text"), isRequired: true };
  backend.transitionsOf["2"] = [to(done, { fields: [notes], resolutions: [FIXED] })];
  backend.transitionsOf["4"] = [to(done, { fields: [notes] })];
  backend.transitionsOf["3"] = [to(done)];
  // Only Jira knows that this one has notes already.
  backend.unknownValues.add("4");
  backend.contents["4"] = {
    ...contentWith([]),
    fields: [{ ...notes, value: { kind: "text", content: "Known" } }],
  };
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}s");
  await user.click(await status("Done"));
  const dialog = await screen.findByRole("dialog", { name: "Change 3 issues to Done" });
  await user.click(within(dialog).getByRole("button", { name: /^Change status/ }));
  expect(within(dialog).getAllByText("Jira requires this.")).toHaveLength(2);

  await user.click(within(dialog).getByRole("button", { name: /^Resolution/ }));
  await user.click(await entry("Fixed"));
  await user.click(within(dialog).getByRole("button", { name: /^Notes/ }));
  await user.keyboard("Works{Enter}");
  await user.click(within(dialog).getByRole("button", { name: /^Change status/ }));
  await waitFor(() => expect(edits()).toHaveLength(3));
  const values = Object.fromEntries(edits().map(([id, { value }]) => [id, value]));
  expect(values["2"]).toMatchObject({
    resolution: FIXED,
    fields: [{ id: notes.id, value: { kind: "text", content: "Works" } }],
  });
  expect(values["4"]).toEqual(done);
  expect(values["3"]).toEqual(done);
});

test("loads missing statuses at once, and goes on without those that cannot be loaded", async () => {
  backend.notLoaded.add("2").add("4");
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
  backend.loadError = "Jira cannot be reached.";
  await user.keyboard("s");
  await screen.findByText("Not loaded yet: DEMO-2, DEMO-4. Jira cannot be reached.");
  closeDialog();

  backend.loadError = undefined;
  backend.loaded = [];
  await user.keyboard("s");
  await status("Done");
  expect(screen.queryByText(/Not loaded yet/)).toBeNull();
  expect(backend.loaded).toEqual(["2 4"]);
});

test("loads what a status asks for from one issue of each type", async () => {
  const done = named("Done");
  for (const id of ["2", "4", "3"]) {
    backend.transitionsOf[id] = [to(done, { hasUnknownForm: true })];
  }
  const user = await renderApp();
  backend.loaded = [];
  backend.onLoad = () => {
    for (const id of ["2", "4", "3"]) backend.transitionsOf[id] = [to(done)];
  };
  await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}s");
  await user.click(await status("Done"));
  await waitFor(() => expect(edits()).toHaveLength(3));
  expect(backend.loaded).toEqual(["2"]);
});

test("moves all issues to another sprint or out of it", async () => {
  const SPRINT = formField("customfield_5", "Sprint", "sprint");
  const next = choice("Oolong");
  backend.options[SPRINT.id] = [choice("Darjeeling")];
  backend.onFindOptions = () => [choice("Darjeeling"), next];
  backend.contents["2"] = contentWith([SPRINT], { [SPRINT.id]: [choice("Darjeeling")] });
  backend.contents["4"] = contentWith([SPRINT]);
  backend.contents["3"] = contentWith([]);
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}f{/Shift}");
  await user.click(await entry("Sprint"));
  await screen.findByRole("dialog", { name: "Change Sprint of 2 issues" });
  await screen.findByText("Sprint cannot change in DEMO-3.");
  expect((await entry("Darjeeling")).textContent).toContain("1 of 2");
  await user.click(await entry("Oolong"));
  const field = { id: SPRINT.id, name: "Sprint", type: "sprint" };
  const edit = (content: Choice[] | null) => ({
    field: "field",
    value: { ...field, value: content && { kind: "choices", content } },
  });
  expect(edits()).toEqual([
    ["2", edit([next])],
    ["4", edit([next])],
  ]);
  expect(backend.before).toEqual([edit([choice("Darjeeling")]), edit(null)]);
});

test("keeps the unfinished form of a single issue instead of changing its status", async () => {
  const done = named("Done");
  const fields = [
    {
      ...formField("customfield_8", "Notes", "text"),
      value: { kind: "text" as const, content: "Half" },
    },
  ];
  const draft = { text: "", status: { ...done, fields }, before: null };
  const form = `status:${done.id} 4`;
  backend.drafts[form] = draft;
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}s");
  await user.click(await status("Done"));
  const dialog = await screen.findByRole("dialog", { name: "Change 1 issue to Done" });
  expect(dialog.textContent).toContain("finish or discard that first: DEMO-4.");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(edits()).toEqual([["2", { field: "status", value: done }]]));
  expect(backend.drafts).toEqual({ [form]: draft });
});

test("does not hide that someone else has changed a status since the picker opened", async () => {
  const done = named("Done");
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}s");
  await status("Done");
  const before = ["2", "4"].map((id) => ISSUES.find((issue) => issue.id === id)!.status);
  const other = backend.transitions.find(({ to }) => to.id !== done.id && to.id !== before[0].id)!;
  backend.issues = ISSUES.map((issue) =>
    issue.id === "2" ? { ...issue, status: other.to } : issue,
  );
  await finishSync({ changed: { issues: ["2"], lists: [{ kind: "mine" }] } });
  await user.click(await status("Done"));
  await waitFor(() => expect(edits()).toHaveLength(2));
  expect(backend.before).toEqual(before.map((value) => ({ field: "status", value })));
});

test("asks Jira whether a field that only works there is filled in already", async () => {
  const done = named("Done");
  for (const id of ["2", "4"]) {
    backend.transitionsOf[id] = [to(done, { needsInput: true, fields: [CHECKLIST] })];
    backend.unknownValues.add(id);
  }
  backend.contents["4"] = {
    ...contentWith([]),
    fields: [{ ...CHECKLIST, value: { kind: "text", content: "Complete" } }],
  };
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}s");
  await user.click(await status("Done"));
  const dialog = await screen.findByRole("dialog", { name: "Change 1 issue to Done" });
  expect(dialog.textContent).toContain("Jira asks for more than Fettle can fill in: DEMO-2.");
  expect(within(dialog).queryByText(/Checklist/)).toBeNull();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(edits()).toEqual([["4", { field: "status", value: done }]]));
});

test("does not hide a change that arrives with the missing statuses", async () => {
  const done = named("Done");
  const before = ISSUES.find(({ id }) => id === "2")!.status;
  const other = backend.transitions.find(({ to }) => to.id !== done.id && to.id !== before.id)!.to;
  backend.notLoaded.add("2");
  const user = await renderApp();
  backend.onLoad = () => {
    backend.issues = ISSUES.map((issue) =>
      issue.id === "2" ? { ...issue, status: other } : issue,
    );
  };
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}s");
  await user.click(await status("Done"));
  await waitFor(() => expect(edits()).toHaveLength(2));
  expect(edits()[0][0]).toBe("2");
  expect(backend.before[0]).toEqual({ field: "status", value: before });
});

test("an issue keeps the resolution that it has already", async () => {
  const open = named("To Do");
  for (const id of ["2", "4", "3"]) {
    backend.transitionsOf[id] = [to(named("Done"), { resolutions: [FIXED, WONT_DO] })];
  }
  const resolution = { id: "resolution", name: "Resolution", type: "other" as const };
  const withResolution = (own: Choice): Content => ({
    ...contentWith([]),
    fields: [{ ...resolution, value: { kind: "choices", content: [own] } }],
  });
  backend.contents["4"] = withResolution(WONT_DO);
  // Jira does not offer this one any more.
  backend.contents["3"] = withResolution({ id: "9", name: "Duplicate" });
  backend.issues = ISSUES.map((issue) => ({ ...issue, status: open }));
  const user = await renderApp();
  await user.keyboard("{Meta>}a{/Meta}s");
  await user.click(await status("Done"));
  const dialog = await screen.findByRole("dialog", { name: "Change 3 issues to Done" });
  expect(dialog.textContent).toMatch(/change these on their own: DEMO-3\./);
  await user.click(within(dialog).getByRole("button", { name: /^Resolution/ }));
  await user.click(await entry("Fixed"));
  await user.click(within(dialog).getByRole("button", { name: /^Change status/ }));
  await waitFor(() => expect(edits()).toHaveLength(3));
  const values = Object.fromEntries(edits().map(([id, { value }]) => [id, value]));
  expect(values["2"]).toMatchObject({ resolution: FIXED });
  expect(values["4"]).toMatchObject({ resolution: WONT_DO });
  expect(backend.before).toContainEqual({
    field: "status",
    value: { ...open, resolution: WONT_DO },
  });
  expect(values["3"]).toBeUndefined();
});

test("does not choose a resolution for an issue that may have one already", async () => {
  const done = named("Done");
  for (const id of ["2", "4"]) backend.transitionsOf[id] = [to(done, { resolutions: [FIXED] })];
  backend.unknownValues.add("4");
  backend.jira = new Error("Jira cannot be reached.");
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}s");
  await user.click(await status("Done"));
  const dialog = await screen.findByRole("dialog", { name: "Change 1 issue to Done" });
  expect(dialog.textContent).toContain("Not loaded yet: DEMO-4.");
});

test("a field that one transition locks is still filled in for the others", async () => {
  const done = named("Done");
  const notes = { ...formField("customfield_8", "Notes", "text"), isRequired: true };
  backend.transitionsOf["2"] = [to(done, { fields: [notes] })];
  const locked = { ...notes, type: "other" as const };
  backend.transitionsOf["4"] = [to(done, { needsInput: true, fields: [locked] })];
  const user = await renderApp();
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}s");
  await user.click(await status("Done"));
  const dialog = await screen.findByRole("dialog", { name: "Change 1 issue to Done" });
  expect(dialog.textContent).toContain("Jira asks for more than Fettle can fill in: DEMO-4.");
  within(dialog).getByRole("button", { name: /^Notes/ });
});
