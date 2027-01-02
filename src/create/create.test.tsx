// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type {
  CreateForm,
  CreateType,
  Creation,
  FieldType,
  FieldValue,
  FormField,
  Issue,
  NewIssue,
  ProjectChoice,
} from "../backend";
import type { AdfNode } from "../shared/RichText";
import {
  backend,
  changeSession,
  finishSync,
  issue,
  ISSUES,
  pause,
  plain,
  renderApp,
  SAM,
  selected,
  SESSION,
  transfer,
  useBackend,
} from "../testing";

useBackend();

const type = (id: string, level: number): CreateType => ({
  id,
  name: id,
  isSubtask: level < 0,
  level,
});
const TYPES = [type("Epic", 1), type("Task", 0), type("Bug", 0), type("Subtask", -1)];
const FORM: CreateForm = {
  fields: ["summary", "description", "assignee", "priority", "labels", "parent"],
  required: ["summary"],
  priorities: [{ id: "2", name: "High" }],
  others: [],
  defaults: {},
  unsupported: [],
  needsReporter: false,
  hasCustomers: false,
};
const forms = (changes: Record<string, Partial<CreateForm>> = {}) =>
  Object.fromEntries(TYPES.map(({ id }) => [id, { ...FORM, ...changes[id] }]));
const project = (id: string, name: string, isChosen = true): ProjectChoice => ({
  id,
  key: name.toUpperCase(),
  name,
  isChosen,
  boards: [],
  releases: [],
});
const field = (id: string, name: string, type: FieldType, isRequired = false): FormField => ({
  id,
  name,
  type,
  isRequired,
});
const SEVERITY = field("10", "Severity", "choice", true);
const REVIEWER = field("11", "Reviewer", "people");
const NOTES = field("12", "Test notes", "longText");
const COMPONENTS = field("components", "Components", "components");
const DUE = field("duedate", "Due date", "date");
const POINTS = field("13", "Story points", "number");
const OTHERS: Partial<CreateForm> = {
  others: [COMPONENTS, DUE, REVIEWER, SEVERITY, POINTS, NOTES],
};
const TEA = { id: "2", key: "TEA", name: "Tea" };
const LOST: Creation = { result: "unknown", reason: "Jira took too long." };

beforeEach(() => {
  backend.projects = [project("1", "Kitchen"), project("2", "Tea"), project("3", "Attic", false)];
  backend.offered = { types: TYPES, forms: forms() };
  backend.options = {
    [SEVERITY.id]: [
      { id: "1", name: "Harmless" },
      { id: "2", name: "Critical" },
    ],
    [COMPONENTS.id]: [{ id: "3", name: "Grinder" }],
  };
});

const dialog = () => screen.getByRole("dialog", { name: "New issue" });
const summary = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Summary" });
const description = () => screen.getByRole("textbox", { name: "Description" });
const button = (name: string | RegExp) => within(dialog()).getByRole("button", { name });
const press = (user: UserEvent) => user.keyboard("{Meta>}{Enter}{/Meta}");
/** The Esc key, which jsdom does not turn into this event. */
const escape = (element: HTMLElement) => fireEvent(element, new Event("cancel"));

async function isReady() {
  await waitFor(() => expect(button(/^Create/).getAttribute("aria-disabled")).toBe("false"));
}

/** Opens the dialog and waits for what Jira asks for. */
async function openDialog(keys = "n") {
  const user = await renderApp();
  await screen.findByRole("button", { name: "Kitchen" });
  await user.keyboard(keys);
  await isReady();
  return user;
}

async function openDialogAgain() {
  const user = await renderApp();
  await screen.findByRole("button", { name: "Kitchen" });
  await user.keyboard("n");
  await screen.findByRole("dialog", { name: "New issue" });
  return user;
}

/** Answers of Jira that wait for the test. */
function hold<T>() {
  let release!: (value: T) => void;
  const answer = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { answer, release };
}

test("creates an issue by keyboard alone and opens it", async () => {
  const user = await openDialog();
  expect(document.activeElement).toBe(summary());

  await user.keyboard("Kettle leaks{Enter}All over the place{Tab}{Enter}");
  await user.keyboard("sam{Enter}");
  await user.tab();
  await user.keyboard("{Enter}");
  await screen.findByRole("option", { name: "High" });
  await user.keyboard("{Enter}");
  await user.tab();
  await user.keyboard("{Enter}");
  await screen.findByRole("option", { name: "kitchen" });
  await user.keyboard("{Enter}Very wet{Enter}");
  escape(screen.getByRole("dialog", { name: "Labels" }));
  await press(user);

  await screen.findByRole("article", { name: "DEMO-9" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toEqual([
    {
      project: { id: "1", key: "KITCHEN", name: "Kitchen" },
      kind: { id: "Task", name: "Task", isSubtask: false },
      summary: "Kettle leaks",
      description: {
        type: "doc",
        version: 1,
        content: [{ type: "paragraph", content: [{ type: "text", text: "All over the place" }] }],
      },
      assignee: SAM,
      priority: { id: "2", name: "High" },
      labels: ["kitchen", "Very-wet"],
      parent: null,
      fields: [],
      emptied: [],
      needsReporter: false,
    },
  ]);
  // Sam's issue opens without joining My issues.
  expect(selected()).toContain("DEMO-2");
  expect(screen.queryByRole("option", { name: /DEMO-9/ })).toBeNull();
  expect(backend.unfinished).toEqual({ draft: null, attempt: null });
});

test("creates an issue by mouse alone, apart from its text", async () => {
  const user = await renderApp();
  await screen.findByRole("button", { name: "Kitchen" });
  await user.click(screen.getByRole("button", { name: "Create issue" }));
  await isReady();
  await user.keyboard("Tea is out");

  await user.click(button("Kitchen"));
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(
    expect.arrayContaining(["KitchenKITCHEN", "TeaTEA"]),
  );
  expect(screen.queryByRole("option", { name: /Attic/ })).toBeNull();
  await user.click(screen.getByRole("option", { name: /Tea TEA|TeaTEA/ }));
  await user.click(await within(dialog()).findByRole("button", { name: "Task" }));
  // A subtask needs a parent.
  expect(screen.queryByRole("option", { name: "Subtask" })).toBeNull();
  await user.click(screen.getByRole("option", { name: "Bug" }));
  await isReady();
  await user.click(button("Create ⌘↵"));

  await screen.findByText("Created DEMO-9");
  await screen.findByRole("heading", { name: "Tea is out" });
  expect(backend.requests).toMatchObject([{ project: TEA, kind: { id: "Bug" } }]);
});

test("begins with the project on the screen, then with the last one used", async () => {
  localStorage.setItem("create", JSON.stringify({ projectId: "2", type: "Bug" }));
  const user = await openDialog();
  button("Tea");
  button("Bug");
  escape(dialog());

  await user.click(screen.getByRole("button", { name: "Kitchen" }));
  await screen.findByRole("heading", { name: "Kitchen" });
  await user.click(screen.getByRole("button", { name: "Create issue" }));
  await waitFor(() => button("Kitchen"));
});

test("remembers the last project for each account", async () => {
  // Saved by a version that did not know accounts. The first one gets it.
  localStorage.setItem("create", JSON.stringify({ projectId: "2", type: "Bug" }));
  const user = await openDialog();
  button("Tea");
  escape(dialog());

  await changeSession({ account: "sam other.atlassian.net" });
  await user.click(await screen.findByRole("button", { name: "Create issue" }));
  await waitFor(() => button("Kitchen"));
  button("Task");
  await user.keyboard("Buy tea");
  await press(user);
  await screen.findByText("Created DEMO-9");

  await changeSession(SESSION);
  await user.click(await screen.findByRole("button", { name: "Create issue" }));
  await waitFor(() => button("Tea"));
  button("Bug");
});

test("creates a subtask of the selected issue", async () => {
  const parent: Issue = {
    ...issue(2, "Kettle does not whistle", "inProgress"),
    project: { id: "3", key: "ATTIC", name: "Attic" },
    kind: { id: "Task", name: "Task", isSubtask: false },
  };
  backend.issues = [parent];
  const user = await openDialog("{Shift>}n{/Shift}");

  button("Attic");
  button("Subtask");
  button("Parent: DEMO-2 Kettle does not whistle");
  await user.keyboard("Fill it");
  await press(user);

  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toMatchObject([
    {
      project: { id: "3" },
      kind: { id: "Subtask" },
      parent: { id: "2", key: "DEMO-2", summary: "Kettle does not whistle" },
    },
  ]);
});

test("a subtask cannot have subtasks", async () => {
  const kind = { id: "Subtask", name: "Subtask", isSubtask: true };
  backend.issues = [{ ...ISSUES[1], project: TEA, kind }];
  const user = await renderApp();

  await user.keyboard("{Shift>}n{/Shift}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("{Enter}");
  await screen.findByRole("article");
  expect(screen.queryByRole("button", { name: "Create subtask" })).toBeNull();
});

test("says when the project has no subtasks", async () => {
  const kind = { id: "Task", name: "Task", isSubtask: false };
  backend.issues = [{ ...ISSUES[1], project: TEA, kind }];
  backend.offered = { types: [type("Task", 0)], forms: forms() };
  const user = await renderApp();
  await user.keyboard("{Shift>}n{/Shift}");

  await screen.findByText("Tea has no type of issue that can belong to DEMO-2.");
  expect(screen.queryByText("Asking Jira what it needs")).toBeNull();
});

test("the parent decides which types fit", async () => {
  const kind = (id: string) => ({ id, name: id, isSubtask: false });
  backend.issues = [
    { ...issue(1, "Open the tea room", "toDo"), kind: kind("Epic") },
    { ...issue(2, "Kettle does not whistle", "toDo"), kind: kind("Bug") },
  ];
  const user = await openDialog();

  await user.click(button("Parent: not set"));
  await user.click(await screen.findByRole("option", { name: /DEMO-2 Kettle/ }));
  await waitFor(() => button("Subtask"));
  await user.click(button(/^Parent/));
  await user.click(await screen.findByRole("option", { name: /DEMO-1 Open the tea room/ }));
  await waitFor(() => button("Task"));
  await user.click(button(/^Parent/));
  await user.click(await screen.findByRole("option", { name: "No parent" }));
  await user.click(button("Task"));
  screen.getByRole("option", { name: "Epic" });
});

test("shows and sends only what is on the form", async () => {
  backend.offered = {
    types: TYPES,
    forms: forms({ Bug: { fields: ["summary", "priority"], needsReporter: true } }),
  };
  const user = await openDialog();
  await user.keyboard("Kettle leaks{Enter}A lot");
  await user.click(button("Labels: not set"));
  await user.click(await screen.findByRole("option", { name: "kitchen" }));
  escape(screen.getByRole("dialog", { name: "Labels" }));

  await user.click(description());
  // In WebKit, a click on a button leaves the focus where it was.
  fireEvent.click(button("Task"));
  await user.click(screen.getByRole("option", { name: "Bug" }));
  await screen.findByText(
    "Bug has no description and no labels in Jira, so yours will not be sent.",
  );
  expect(document.activeElement).toBe(summary());
  expect(within(dialog()).queryByRole("button", { name: /^Labels/ })).toBeNull();
  await press(user);

  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toMatchObject([{ description: null, labels: [], needsReporter: true }]);
});

/** Opens the picker of a field that is not in sight yet. */
async function pickMore(user: UserEvent, name: string) {
  await user.click(button("More fields"));
  await user.click(await screen.findByRole("option", { name }));
}

test("asks for the fields that Jira requires", async () => {
  backend.offered = { types: TYPES, forms: forms({ Task: OTHERS }) };
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  expect(within(dialog()).queryByRole("button", { name: /^Story points/ })).toBeNull();
  await press(user);
  screen.getByText("Severity: Jira requires this.");
  expect(backend.requests).toEqual([]);

  await user.click(button("Severity: not set, required"));
  await user.click(await screen.findByRole("option", { name: "Critical" }));
  expect(screen.queryByText("Severity: Jira requires this.")).toBeNull();
  expect(button("Severity: Critical").textContent).toBe("Severity Critical");
  await press(user);

  await screen.findByText("Created DEMO-9");
  const { isRequired: _, ...severity } = SEVERITY;
  expect(backend.requests).toMatchObject([
    {
      fields: [
        { ...severity, value: { kind: "choices", content: [{ id: "2", name: "Critical" }] } },
      ],
    },
  ]);
});

test("fills in other fields on request", async () => {
  backend.offered = { types: TYPES, forms: forms({ Task: OTHERS }) };
  backend.onFindPeople = () => [{ id: "7", name: "Robin" }];
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await user.click(button("Severity: not set, required"));
  await user.click(await screen.findByRole("option", { name: "Harmless" }));

  await pickMore(user, "Story points");
  await user.keyboard("2,5{Enter}");
  button("Story points: 2.5");

  await pickMore(user, "Reviewer");
  await user.click(await screen.findByRole("option", { name: /^Sam/ }));
  await user.keyboard("Rob");
  await user.click(await screen.findByRole("option", { name: "Robin" }));
  escape(screen.getByRole("dialog", { name: "Reviewer" }));
  button(`Reviewer: ${SAM.name}, Robin`);

  await pickMore(user, "Test notes");
  const notes = await screen.findByRole("textbox", { name: "Test notes" });
  await waitFor(() => expect(document.activeElement).toBe(notes));
  await user.keyboard("Wear");
  await user.clear(notes);
  await user.keyboard("Wear gloves");

  // Emptying a field takes it back.
  await user.click(button("Story points: 2.5"));
  await user.clear(screen.getByRole("textbox", { name: "Story points" }));
  await user.keyboard("{Enter}");
  expect(within(dialog()).queryByRole("button", { name: /^Story points/ })).toBeNull();
  await press(user);

  await screen.findByText("Created DEMO-9");
  const [{ fields }] = backend.requests as NewIssue[];
  expect(fields.map(({ name }) => name)).toEqual(["Severity", "Reviewer", "Test notes"]);
  expect(fields[1].value).toEqual({ kind: "people", content: [SAM, { id: "7", name: "Robin" }] });
  expect(JSON.stringify(fields[2].value)).toContain("Wear gloves");
});

const chosen = (id: string, name: string): FieldValue => ({
  kind: "choices",
  content: [{ id, name }],
});
const text = (text: string): AdfNode => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const longText = (words: string): FieldValue => ({ kind: "longText", content: text(words) });
const LEVEL = field("14", "Level", "choice");
const DEFAULTS: Partial<CreateForm> = {
  others: [LEVEL, POINTS, NOTES],
  defaults: {
    priority: chosen("3", "Medium"),
    [LEVEL.id]: chosen("1", "Harmless"),
    [NOTES.id]: longText("Test it"),
  },
};

/** Shows what Jira fills in for a task. */
async function openWithDefaults() {
  backend.offered = { types: TYPES, forms: forms({ Task: DEFAULTS }) };
  backend.options[LEVEL.id] = backend.options[SEVERITY.id];
  return openDialog();
}

test("shows and sends the default values of Jira", async () => {
  const user = await openWithDefaults();
  expect(button("Priority: Medium").textContent).toBe("Medium");
  button("Level: Harmless");
  expect(screen.getByRole("textbox", { name: "Test notes" }).textContent).toBe("Test it");

  await user.keyboard("Kettle leaks");
  await user.click(button("Level: Harmless"));
  await user.click(await screen.findByRole("option", { name: "Critical" }));
  await user.click(button("Priority: Medium"));
  await user.click(await screen.findByRole("option", { name: "High" }));
  await press(user);

  await screen.findByText("Created DEMO-9");
  const [{ priority, fields, emptied }] = backend.requests as NewIssue[];
  expect(priority).toEqual({ id: "2", name: "High" });
  expect(fields.map(({ id, value }) => [id, value])).toEqual([
    [LEVEL.id, chosen("2", "Critical")],
    [NOTES.id, longText("Test it")],
  ]);
  expect(emptied).toEqual([]);
});

test("default values are not part of the unfinished issue", async () => {
  const user = await openWithDefaults();
  button("Priority: Medium");
  expect(within(dialog()).queryByRole("button", { name: "Discard" })).toBeNull();
  await user.keyboard("Kettle");
  await waitFor(() =>
    expect(backend.unfinished.draft).toMatchObject({
      summary: "Kettle",
      priority: null,
      fields: [],
    }),
  );
});

test("default values never replace what an unfinished issue has", async () => {
  const { id, name, type } = LEVEL;
  backend.unfinished.draft = {
    ...EMPTY,
    project: TEA,
    summary: "Kettle leaks",
    priority: { id: "2", name: "High" },
    fields: [{ id, name, type, value: chosen("2", "Critical") }],
  };
  await openWithDefaults();
  button("Priority: High");
  button("Level: Critical");
});

test("an emptied default value stays empty, also after a restart", async () => {
  let user = await openWithDefaults();
  await user.click(button("Level: Harmless"));
  await user.click(await screen.findByRole("option", { name: "None" }));
  expect(within(dialog()).queryByRole("button", { name: /^Level/ })).toBeNull();
  escape(dialog());
  await waitFor(() =>
    expect(backend.unfinished.draft).toMatchObject({ emptied: [{ id: LEVEL.id }] }),
  );

  cleanup();
  user = await openWithDefaults();
  expect(within(dialog()).queryByRole("button", { name: /^Level/ })).toBeNull();
  await user.keyboard("Kettle leaks");
  await press(user);
  await screen.findByText("Created DEMO-9");
  const { isRequired: _, ...level } = LEVEL;
  expect(backend.requests).toMatchObject([{ fields: [{ id: NOTES.id }], emptied: [level] }]);
});

test("says when Jira may fill in an emptied field again", async () => {
  const user = await openWithDefaults();
  await user.keyboard("Kettle leaks");
  await user.clear(screen.getByRole("textbox", { name: "Test notes" }));
  screen.getByText("Jira has a default value for Test notes and may fill it in again.");
  expect(screen.getByRole("textbox", { name: "Test notes" }).textContent).toBe("");
  await press(user);
  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toMatchObject([{ fields: [{ id: LEVEL.id }], emptied: [] }]);
});

test("every type has its own default values", async () => {
  backend.offered = {
    types: TYPES,
    forms: forms({
      Task: DEFAULTS,
      Bug: {
        others: [{ ...LEVEL, isRequired: true }],
        defaults: { description: longText("Steps"), [LEVEL.id]: chosen("2", "Critical") },
      },
    }),
  };
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await user.click(button("Task"));
  await user.click(screen.getByRole("option", { name: "Bug" }));
  await waitFor(() => button("Level: Critical"));
  button("Priority: not set");
  expect(description().textContent).toBe("Steps");
  expect(screen.queryByText(/will not be sent/)).toBeNull();
  await press(user);
  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toMatchObject([
    { priority: null, description: text("Steps"), fields: [{ value: chosen("2", "Critical") }] },
  ]);
});

test("keeps what still fits after choosing another project or type", async () => {
  backend.offered = {
    types: TYPES,
    forms: forms({ Task: { others: [COMPONENTS, DUE, POINTS] }, Bug: { others: [DUE] } }),
  };
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await pickMore(user, "Story points");
  await user.keyboard("3{Enter}");
  await pickMore(user, "Components");
  await user.click(await screen.findByRole("option", { name: "Grinder" }));
  escape(screen.getByRole("dialog", { name: "Components" }));

  await user.click(button("Kitchen"));
  await user.click(screen.getByRole("option", { name: /^Tea/ }));
  await waitFor(() => button("Story points: 3"));
  expect(within(dialog()).queryByRole("button", { name: /^Components/ })).toBeNull();

  await user.click(button("Task"));
  await user.click(screen.getByRole("option", { name: "Bug" }));
  await screen.findByText("Bug has no Story points in Jira, so yours will not be sent.");
  await press(user);
  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toMatchObject([{ fields: [] }]);
});

test("the long text of another type does not take the focus", async () => {
  backend.offered = { types: TYPES, forms: forms({ Task: OTHERS, Bug: { others: [NOTES] } }) };
  const user = await openDialog();
  await pickMore(user, "Test notes");
  const notes = await screen.findByRole("textbox", { name: "Test notes" });
  await waitFor(() => expect(document.activeElement).toBe(notes));
  await user.keyboard("Wear gloves");

  await user.click(button("Task"));
  await user.click(screen.getByRole("option", { name: "Bug" }));
  await user.click(summary());
  await screen.findByRole("textbox", { name: "Test notes" });
  await user.keyboard("Kettle leaks");
  expect(summary().value).toBe("Kettle leaks");
});

test("tells an empty time from none at all", async () => {
  const times = field("timetracking", "Time tracking", "timeTracking");
  backend.offered = { types: TYPES, forms: forms({ Task: { others: [times] } }) };
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await pickMore(user, "Time tracking");
  await user.keyboard("2d{Tab}0m{Enter}");
  await user.click(button("Time tracking: 2d estimated"));
  await user.clear(screen.getByRole("textbox", { name: "Estimated" }));
  await user.keyboard("{Enter}");
  button("Time tracking: 0m");
  await press(user);
  await screen.findByText("Created DEMO-9");
  const content = { estimate: null, remaining: "0m", spent: null };
  expect(backend.requests).toMatchObject([{ fields: [{ value: { content } }] }]);
});

test("names the field that Jira refuses", async () => {
  backend.offered = { types: TYPES, forms: forms({ Task: { others: [POINTS] } }) };
  backend.onCreate = () => ({ result: "refused", reason: "", fields: { 13: "Too many." } });
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await press(user);
  await screen.findByText("Story points: Too many.");
});

test("goes on with a new issue of an older version", async () => {
  backend.unfinished = {
    draft: { ...EMPTY, project: TEA, summary: "Kettle leaks" },
    attempt: null,
  };
  const user = await openDialog();
  await press(user);
  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toMatchObject([{ summary: "Kettle leaks", fields: [] }]);
});

test("says when a type needs more than Fettle can fill in", async () => {
  backend.offered = { types: TYPES, forms: forms({ Bug: { unsupported: ["Severity"] } }) };
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await user.click(button("Task"));
  await user.click(screen.getByRole("option", { name: "Bug" }));

  await screen.findByText(/Bug also needs Severity/);
  await press(user);
  expect(backend.requests).toEqual([]);
  await user.click(button("Open Kitchen in Jira"));
  await waitFor(() =>
    expect(backend.opened).toEqual(["https://example.atlassian.net/browse/KITCHEN"]),
  );
  expect(summary().value).toBe("Kettle leaks");
});

test("says what is missing next to its field", async () => {
  backend.offered = {
    types: TYPES,
    forms: forms({ Task: { required: ["summary", "description", "assignee"] } }),
  };
  const user = await openDialog();

  await press(user);
  screen.getByText("The summary cannot be empty.");
  screen.getByText("Jira requires this.");
  screen.getByText("Assignee: Jira requires this.");
  await user.click(summary());
  await user.paste("x".repeat(256));
  expect(screen.queryByText("The summary cannot be empty.")).toBeNull();
  await press(user);
  screen.getByText("Jira allows 255 characters, this has 256.");
  expect(backend.requests).toEqual([]);
});

test("shows the reasons of Jira and sends the corrected issue", async () => {
  backend.onCreate = () => ({
    result: "refused",
    reason: "Not today.",
    fields: { summary: "Too short.", priority: "Too high.", customfield_1: "Say more." },
  });
  const user = await openDialog();
  await user.keyboard("Tea");
  await press(user);

  await screen.findByText("Too short.");
  screen.getByText("Priority: Too high.");
  screen.getByText("Say more.");
  screen.getByText("Not today.");

  backend.onCreate = () => ({ result: "created", key: "DEMO-9", id: "9" });
  await user.keyboard(" is out");
  expect(screen.queryByText("Too short.")).toBeNull();
  await press(user);
  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toMatchObject([{ summary: "Tea" }, { summary: "Tea is out" }]);
});

test("sends an issue only once, also after closing and reopening the dialog", async () => {
  const { answer, release } = hold<Creation>();
  backend.onCreate = () => answer;
  const user = await openDialog();
  await user.keyboard("Kettle leaks");

  await press(user);
  await press(user);
  await user.keyboard("!");
  escape(dialog());
  await user.keyboard("n");
  await screen.findByRole("button", { name: /^Creating/ });
  await press(user);
  expect(summary().value).toBe("Kettle leaks");
  expect(within(dialog()).queryByRole("button", { name: "Discard" })).toBeNull();
  release({ result: "created", key: "DEMO-9", id: "9" });

  await screen.findByRole("article", { name: "DEMO-9" });
  expect(backend.requests).toHaveLength(1);
});

test("a late answer does not take the user away from something else", async () => {
  const { answer, release } = hold<Creation>();
  backend.onCreate = () => answer;
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await press(user);
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  escape(dialog());
  await user.keyboard("{Enter}");
  await screen.findByRole("article", { name: "DEMO-2" });

  release({ result: "created", key: "DEMO-9", id: "9" });

  await screen.findByText("Created DEMO-9");
  screen.getByRole("article", { name: "DEMO-2" });
});

test("a late failure tells the user where to look", async () => {
  const { answer, release } = hold<Creation>();
  backend.onCreate = () => answer;
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await press(user);
  escape(dialog());

  release(LOST);

  await screen.findByText("The new issue needs your attention. Press N to see why.");
  await user.keyboard("n");
  await screen.findByText(/does not know whether Jira has created this issue/);
});

test("looks for an issue after a lost response instead of sending it again", async () => {
  backend.onCreate = () => LOST;
  const user = await openDialog();
  await user.keyboard("Missing lid");
  await press(user);

  await screen.findByText(/does not know whether Jira has created this issue/);
  screen.getByText("Jira took too long.");
  await press(user);
  expect(within(dialog()).queryByRole("button", { name: "Create again" })).toBeNull();

  await user.click(button("Look for it"));
  await screen.findByText(/Jira does not show the issue/);
  backend.onFindCreated = () => ({ result: "created", key: "TEA-42", id: "0042" });
  await user.click(button("Look again"));

  await screen.findByRole("article", { name: "TEA-42" });
  await screen.findByRole("heading", { name: "Missing lid" });
  expect(backend.requests).toHaveLength(1);
});

async function readyToRetry() {
  backend.unfinished = { draft: { ...EMPTY, project: TEA, summary: "Kettle leaks" }, attempt: {} };
  const user = await renderApp();
  await user.keyboard("n");
  await user.click(await screen.findByRole("button", { name: "Look for it" }));
  const again = await screen.findByRole("button", { name: "Create again" });
  await waitFor(() => expect(again.getAttribute("aria-disabled")).toBe("false"));
  return { user, again };
}

test("creates an issue again only when the user says so", async () => {
  const { user, again } = await readyToRetry();

  await user.click(again);

  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toMatchObject([{ summary: "Kettle leaks", project: TEA }]);
});

test("creating again uses an issue that has arrived meanwhile", async () => {
  const { user, again } = await readyToRetry();
  backend.onFindCreated = () => ({ result: "created", key: "DEMO-9", id: "9" });

  await user.click(again);

  await screen.findByText("Created DEMO-9");
  expect(backend.requests).toEqual([]);
});

test("stays careful when creating again fails", async () => {
  const { user, again } = await readyToRetry();
  backend.onCreate = () => {
    throw "Could not reach Jira.";
  };

  await user.click(again);

  await screen.findByText("Could not reach Jira.");
  button("Look again");
  expect(backend.unfinished.attempt).not.toBeNull();
  expect(summary().value).toBe("Kettle leaks");
});

test("the next issue is safe when Fettle could not save that the last one is created", async () => {
  backend.onCreate = async () => {
    backend.draftError = "The disk is full";
    return { result: "created", key: "DEMO-9", id: null };
  };
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await press(user);
  await screen.findByText(/^Created DEMO-9/);
  // The database still has the old text and attempt.
  backend.unfinished.attempt = {};

  await user.keyboard("n");
  await isReady();
  await user.keyboard("Tea is out");
  await screen.findByText("This is not saved yet: The disk is full");
  await press(user);
  await waitFor(() => expect(summary().readOnly).toBe(false));
  expect(backend.requests).toHaveLength(1);
  expect(summary().value).toBe("Tea is out");

  backend.draftError = undefined;
  backend.onCreate = () => ({ result: "created", key: "DEMO-9", id: "9" });
  await press(user);
  await screen.findByRole("article", { name: "DEMO-9" });
  expect(backend.requests).toMatchObject([{ summary: "Kettle leaks" }, { summary: "Tea is out" }]);
});

test("never gives an unfinished issue to another account", async () => {
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  backend.session = { ...backend.session, account: "sam" };
  backend.unfinished = { draft: { summary: "Theirs" }, attempt: {} };
  escape(dialog());

  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(backend.unfinished.draft).toEqual({ summary: "Theirs" });
});

const EMPTY = {
  project: null,
  kind: null,
  summary: "",
  description: null,
  assignee: null,
  priority: null,
  labels: [],
  parent: null,
};

test("an unfinished issue survives Esc and a restart", async () => {
  let user = await openDialog();
  await user.keyboard("Kettle leaks{Enter}A lot");
  escape(dialog());
  await waitFor(() => expect(backend.unfinished.draft).toMatchObject({ summary: "Kettle leaks" }));
  screen.getByRole("img", { name: "Unfinished" });

  cleanup();
  user = await openDialog();
  expect(summary().value).toBe("Kettle leaks");
  expect(description().textContent).toBe("A lot");

  await user.click(button("Discard"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(backend.unfinished.draft).toBeNull());
  expect(screen.queryByRole("img", { name: "Unfinished" })).toBeNull();
  await user.keyboard("n");
  await waitFor(() => expect(summary().value).toBe(""));
});

test("formats the description, mentions someone and sends both", async () => {
  const user = await openDialog();
  await user.keyboard("Kettle leaks{Enter}{Meta>}b{/Meta}Wet{Meta>}b{/Meta} @sam");
  await screen.findByRole("option", { name: "Sam Potter" });
  await user.keyboard("{Enter}");
  await press(user);

  await screen.findByText("Created DEMO-9");
  const content = [
    { type: "text", text: "Wet", marks: [{ type: "strong" }] },
    { type: "text", text: " " },
    { type: "mention", attrs: { id: "sam", text: "@Sam Potter" } },
    { type: "text", text: " " },
  ];
  expect(backend.requests).toMatchObject([
    { description: { type: "doc", content: [{ type: "paragraph", content }] } },
  ]);
});

test("Esc in the link dialog leaves the new issue open", async () => {
  const user = await openDialog();
  await user.keyboard("Kettle leaks{Enter}Wet{Shift>}{ArrowLeft}{/Shift}");
  await user.click(button("Link"));
  escape(screen.getByRole("dialog", { name: "Link" }));

  expect(screen.queryByRole("dialog", { name: "Link" })).toBeNull();
  dialog();
});

test("tasks cannot be ticked while the issue may be in Jira already", async () => {
  const task = { type: "taskItem", attrs: { localId: "2", state: "TODO" }, content: [] };
  const content = [{ type: "taskList", attrs: { localId: "1" }, content: [task] }];
  const description = { type: "doc", version: 1, content };
  backend.unfinished = {
    draft: { ...EMPTY, project: TEA, summary: "Leaks", description },
    attempt: {},
  };
  const user = await renderApp();
  await user.keyboard("n");
  const box = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Done" });
  await user.click(box);
  expect(box.checked).toBe(false);
});

test("continues a description that an older version has saved as plain text", async () => {
  backend.unfinished.draft = { ...EMPTY, project: TEA, summary: "Leaks", description: "A\n\nB" };
  await openDialog();
  const paragraphs = [...description().querySelectorAll("p")];
  expect(paragraphs.map((paragraph) => paragraph.textContent)).toEqual(["A", "B"]);
});

test("saves the unfinished issue when the window loses the focus and before Cmd+Q", async () => {
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await user.keyboard("{Meta>}");
  expect(backend.unfinished.draft).toMatchObject({ summary: "Kettle leaks" });

  await user.keyboard("{/Meta}!");
  await act(async () => fireEvent.blur(window));
  expect(backend.unfinished.draft).toMatchObject({ summary: "Kettle leaks!" });
});

test("a subtask does not replace an unfinished issue without asking", async () => {
  const kind = { id: "Task", name: "Task", isSubtask: false };
  backend.issues = [{ ...ISSUES[1], project: TEA, kind }];
  backend.unfinished.draft = { ...EMPTY, project: TEA, summary: "Kettle leaks" };
  const user = await openDialog("{Shift>}n{/Shift}");
  expect(summary().value).toBe("Kettle leaks");

  await user.click(button("Discard it and create a subtask of DEMO-2"));

  await waitFor(() => button("Parent: DEMO-2 Kettle does not whistle"));
  expect(summary().value).toBe("");
  expect(document.activeElement).toBe(summary());
});

test("without a connection it says so, keeps everything and goes on later", async () => {
  backend.offered = new Error("Could not reach Jira.");
  const user = await renderApp();
  await screen.findByRole("button", { name: "Kitchen" });
  await user.keyboard("n");
  await screen.findByText("Could not reach Jira. What you type is kept.");
  await user.keyboard("Kettle leaks");
  await press(user);
  expect(backend.requests).toEqual([]);

  backend.offered = { types: TYPES, forms: forms() };
  await finishSync({});
  await isReady();
  expect(summary().value).toBe("Kettle leaks");

  backend.onCreate = () => {
    backend.unfinished.attempt = null;
    throw "Could not reach example.atlassian.net.";
  };
  await press(user);
  await screen.findByText("Could not reach example.atlassian.net.");
  expect(summary().value).toBe("Kettle leaks");
  expect(summary().readOnly).toBe(false);
});

test("opens at once with the remembered types and then shows those Jira has now", async () => {
  backend.remembered = { types: [type("Story", 0)], forms: { Story: FORM } };
  const { answer, release } = hold<CreateType[]>();
  const forms = { Story: FORM, Task: FORM };
  backend.offered = { types: answer, forms };
  await openDialog();
  button("Story");

  release([type("Task", 0)]);

  await waitFor(() => button("Task"));
});

test("a slow answer for another project changes nothing", async () => {
  const { answer, release } = hold<CreateType[]>();
  backend.offered = { types: answer, forms: forms() };
  const user = await renderApp();
  await screen.findByRole("button", { name: "Kitchen" });
  await user.keyboard("n");
  await waitFor(() => button("Kitchen"));
  backend.offered = { types: [type("Bug", 0)], forms: forms() };
  await user.click(button("Kitchen"));
  await user.click(screen.getByRole("option", { name: /Tea/ }));
  await waitFor(() => button("Bug"));

  release([type("Task", 0)]);

  await new Promise((resolve) => setTimeout(resolve, 20));
  button("Bug");
});

test("offers to choose projects when there are none", async () => {
  backend.projects = [project("3", "Attic", false)];
  const user = await renderApp();
  await user.keyboard("n");

  await user.click(await within(dialog()).findByRole("button", { name: "Choose projects" }));

  screen.getByRole("dialog", { name: "Choose projects" });
});

test("does not overwrite an unfinished issue that cannot be read", async () => {
  backend.unfinished.draft = { ...EMPTY, project: TEA, summary: "Kettle leaks" };
  backend.draftError = "The disk is busy";
  const user = await renderApp();
  await user.keyboard("n");
  await screen.findByText("Fettle cannot check for an unfinished issue: The disk is busy");
  expect(summary().readOnly).toBe(true);
  escape(dialog());

  backend.draftError = undefined;
  await user.keyboard("n");
  await waitFor(() => expect(summary().value).toBe("Kettle leaks"));
});

test("an issue that could not be loaded still counts as created", async () => {
  backend.onCreate = () => ({ result: "created", key: "DEMO-9", id: null });
  const user = await openDialog();
  await user.keyboard("Kettle leaks");
  await press(user);

  await screen.findByText("Created DEMO-9. Fettle could not load it yet.");
  expect(screen.queryByRole("dialog")).toBeNull();
});

const image = () => new File(["tea"], "image.png", { type: "image/png" });
const pasteImage = () => fireEvent.paste(description(), { clipboardData: transfer([image()]) });
const descriptions = () =>
  backend.requests.filter((request) => Array.isArray(request) && request[0] === "9");

/** Writes an issue with a picture between two lines. */
async function writeWithPicture(user: UserEvent) {
  await user.keyboard("Kettle leaks{Enter}First");
  pasteImage();
  await user.keyboard("Then");
  within(description()).getByRole("img");
}

test("puts a picture into the description as soon as the issue exists", async () => {
  const user = await openDialog();
  await writeWithPicture(user);
  expect(backend.attached).toEqual([]);
  await press(user);

  await waitFor(() => expect(descriptions()).toHaveLength(1));
  const sent = backend.requests[0] as NewIssue;
  expect(JSON.stringify(sent.description)).toContain("First");
  expect(JSON.stringify(sent.description)).not.toContain("fettlePicture");
  const [[issueId, name]] = backend.attached;
  expect(issueId).toBe("9");
  expect(descriptions()).toMatchObject([
    [
      "9",
      {
        field: "description",
        value: {
          content: [
            { content: [{ text: "First" }] },
            {
              type: "mediaSingle",
              content: [{ attrs: { id: "media new 0", alt: name, width: 640 } }],
            },
            { content: [{ text: "Then" }] },
          ],
        },
      },
    ],
  ]);
  await waitFor(() => expect(backend.drafts).toEqual({}));
  expect(screen.queryByText(/Not saved:/)).toBeNull();
});

test("keeps the picture of a new issue as an unfinished description when the upload fails", async () => {
  backend.onSend = () => {
    throw "Could not reach Jira.";
  };
  const user = await openDialog();
  await writeWithPicture(user);
  await press(user);

  await screen.findByText(/DEMO-9 has no pictures in its description yet\./);
  expect(descriptions()).toEqual([]);
  backend.onSend = () => undefined;
  await user.click(screen.getByRole("button", { name: "Continue" }));
  const report = await screen.findByText(/is not in the text yet: Could not reach Jira\./);
  await user.click(within(report).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText(/is not in the text yet/)).toBeNull());
  await user.click(screen.getByRole("button", { name: "Save ⌘↵" }));
  await waitFor(() => expect(descriptions()).toHaveLength(1));
  expect(JSON.stringify(descriptions())).toContain("media new 0");
});

test("also finishes the description while it is open", async () => {
  const { promise, resume } = pause();
  backend.onSend = () => promise;
  const user = await openDialog();
  await writeWithPicture(user);
  await press(user);

  await user.click(await screen.findByRole("button", { name: "Continue" }));
  await screen.findByText("You can send this text when its picture is attached");
  await resume();
  await waitFor(() => expect(descriptions()).toHaveLength(1));
  await waitFor(() => expect(backend.drafts).toEqual({}));
  within(description()).getByRole("button", { name: /^Show image-/ });
  await user.click(screen.getByRole("button", { name: "Save ⌘↵" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
  expect(descriptions()).toHaveLength(1);
});

test("leaves the description to the user who has gone on with it", async () => {
  const { promise, resume } = pause();
  backend.onSend = () => promise;
  const user = await openDialog();
  await writeWithPicture(user);
  await press(user);

  await user.click(await screen.findByRole("button", { name: "Continue" }));
  await user.click(await screen.findByRole("textbox", { name: "Description" }));
  await user.keyboard("More");
  await resume();
  await waitFor(() => expect(JSON.stringify(backend.drafts)).toContain("media new 0"));
  expect(descriptions()).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Save ⌘↵" }));
  await waitFor(() => expect(JSON.stringify(descriptions())).toContain("More"));
});

test("keeps the pictures while the new issue is lost", async () => {
  backend.onCreate = () => LOST;
  const user = await openDialog();
  await writeWithPicture(user);
  await press(user);
  backend.onFindCreated = () => ({ result: "created", key: "DEMO-9", id: "9" });
  await user.click(await screen.findByRole("button", { name: "Look for it" }));
  await waitFor(() => expect(descriptions()).toHaveLength(1));
  expect(backend.attached).toHaveLength(1);
  // Someone else can have changed the description in the meantime.
  const { description: value } = backend.requests[0] as NewIssue;
  expect(backend.before).toEqual([{ field: "description", value }]);
});

test("attaches no picture when its text cannot become an unfinished description", async () => {
  backend.onCreate = () => {
    backend.draftError = "The disk is full.";
    return { result: "created", key: "DEMO-9", id: "9" };
  };
  const user = await openDialog();
  await writeWithPicture(user);
  await press(user);
  await screen.findByText(/Created DEMO-9, but without its pictures\./);
  expect(backend.attached).toEqual([]);
});

test("keeps the pictures of a lost issue when its form has no description any more", async () => {
  backend.onCreate = () => LOST;
  const user = await openDialog();
  await writeWithPicture(user);
  await press(user);
  await screen.findByRole("button", { name: "Look for it" });
  escape(dialog());

  backend.offered = { types: TYPES, forms: forms({ Task: { fields: ["summary"] } }) };
  await user.keyboard("n");
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
  backend.onFindCreated = () => ({ result: "created", key: "DEMO-9", id: "9" });
  await user.click(screen.getByRole("button", { name: "Look for it" }));
  await waitFor(() => expect(descriptions()).toHaveLength(1));
  expect(backend.attached).toHaveLength(1);
});

test("adds the pictures to the description that the user is writing for a lost issue", async () => {
  backend.onCreate = () => LOST;
  const user = await openDialog();
  await writeWithPicture(user);
  await press(user);
  await screen.findByRole("button", { name: "Look for it" });
  const draft = { text: "Newer", document: plain("Newer"), before: null };
  backend.drafts["description 9"] = draft;

  backend.onFindCreated = () => ({ result: "created", key: "DEMO-9", id: "9" });
  await user.click(screen.getByRole("button", { name: "Look for it" }));
  await waitFor(() => expect(JSON.stringify(backend.drafts)).toMatch(/Newer.*fettlePicture/));
  await waitFor(() => expect(backend.attached).toHaveLength(1));
  await user.click(await screen.findByRole("button", { name: "Continue" }));
  await user.click(await screen.findByRole("button", { name: "Save ⌘↵" }));
  await waitFor(() => expect(JSON.stringify(descriptions())).toMatch(/Newer.*media new 0/));
  expect(descriptions()).toHaveLength(1);
});

test("attaches no picture when the new issue turns out to have customers", async () => {
  backend.isCreatedPublic = true;
  const user = await openDialog();
  await writeWithPicture(user);
  await press(user);
  await screen.findByText(/Created DEMO-9, but without its pictures\./);
  expect(backend.attached).toEqual([]);
});

test("does not send the description with its pictures when the user has discarded it", async () => {
  const { promise, resume } = pause();
  backend.onSend = () => promise;
  const user = await openDialog();
  await writeWithPicture(user);
  await press(user);

  await user.click(await screen.findByRole("button", { name: "Discard" }));
  await resume();
  await waitFor(() => expect(backend.contents["9"]?.attachments).toHaveLength(1));
  await waitFor(() => expect(backend.drafts).toEqual({}));
  expect(descriptions()).toEqual([]);
  expect(screen.queryByText(/has no pictures/)).toBeNull();
});

test.each([true, null])(
  "takes no pictures when the project has or may have customers: %s",
  async (hasCustomers) => {
    backend.offered = { types: TYPES, forms: forms({ Task: { hasCustomers } }) };
    const user = await openDialog();
    await user.keyboard("Kettle leaks{Enter}");
    pasteImage();
    expect(within(description()).queryByRole("img")).toBeNull();

    // A picture from another type or project has to go first.
    await user.click(button("Task"));
    await user.click(await screen.findByRole("option", { name: "Bug" }));
    await isReady();
    pasteImage();
    await user.click(button("Bug"));
    await user.click(await screen.findByRole("option", { name: "Task" }));
    await screen.findByText(/Customers may be able to see this project/);
    await press(user);
    expect(backend.requests).toEqual([]);
    await user.click(button("Remove picture"));
    await press(user);
    await screen.findByText("Created DEMO-9");
    expect(backend.attached).toEqual([]);
  },
);

test("says that a picture is gone after a restart", async () => {
  const user = await openDialog();
  await writeWithPicture(user);
  await waitFor(() => expect(JSON.stringify(backend.unfinished)).toContain("Then"));
  cleanup();

  await openDialogAgain();
  await screen.findByText(/Fettle does not have the file any more\./);
  await press(user);
  expect(backend.requests).toEqual([]);
  await user.click(button("Remove picture"));
  await press(user);
  await screen.findByText("Created DEMO-9");
});

test("finds a lost issue after a restart, whose picture is gone", async () => {
  backend.onCreate = () => LOST;
  let user = await openDialog();
  await writeWithPicture(user);
  await press(user);
  await screen.findByRole("button", { name: "Look for it" });
  cleanup();

  backend.onFindCreated = () => ({ result: "created", key: "DEMO-9", id: "9" });
  user = await openDialogAgain();
  await user.click(await screen.findByRole("button", { name: "Look for it" }));
  await screen.findByText(/DEMO-9 has no pictures in its description yet\./);
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByText(/Jira does not have the file\./);
});

test("asks for text when Jira requires a description, because a picture only follows later", async () => {
  backend.offered = {
    types: TYPES,
    forms: forms({ Task: { required: ["summary", "description"] } }),
  };
  const user = await openDialog();
  await user.keyboard("Kettle leaks{Enter}");
  pasteImage();
  await press(user);
  await screen.findByText(/Jira requires some text here/);
  expect(backend.requests).toEqual([]);
});
