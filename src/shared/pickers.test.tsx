// @vitest-environment jsdom
import { emit } from "@tauri-apps/api/event";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type {
  Edit,
  FieldType,
  FieldValue,
  FilledField,
  FormField,
  Issue,
  Status,
} from "../backend";
import {
  backend,
  EMPTY_CONTENT,
  ISSUES,
  renderApp,
  SAM,
  selected,
  STATUSES,
  useBackend,
} from "../testing";

useBackend();

const DONE = { id: "10", name: "Fixed" };

test("changes the status of the selected issue from the list", async () => {
  const user = await renderApp();

  await user.keyboard("s");
  const dialog = await screen.findByRole("dialog", { name: "Change status of DEMO-2" });
  await within(dialog).findByText("To Do");
  // The current status is not a choice.
  expect(within(dialog).queryByText("In Progress")).toBeNull();
  await user.keyboard("to{Enter}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toEqual([["2", { field: "status", value: STATUSES[0] }]]);
  expect(selected()).toContain("DEMO-2");
  const row = screen.getByRole("option", { selected: true });
  within(row).getByRole("img", { name: "To Do" });
});

test("asks for the resolution when Jira requires one", async () => {
  backend.transitions = [
    {
      to: STATUSES[2],
      needsInput: false,
      fields: [],
      optional: [],
      hasUnknownForm: false,
      resolutions: [DONE, { id: "11", name: "Won't do" }],
    },
  ];
  const user = await renderApp();

  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  expect(backend.requests).toEqual([]);
  await screen.findByRole("dialog", { name: "Resolution for Done" });
  await user.keyboard("fix{Enter}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toEqual([
    ["2", { field: "status", value: { ...STATUSES[2], resolution: DONE } }],
  ]);
});

const field = (id: string, name: string, type: FieldType): FormField => ({
  id,
  name,
  type,
  isRequired: true,
});
const REVIEWER = field("11", "Reviewer", "people");
const SEVERITY = field("12", "Severity", "choice");
const NOTES = field("13", "Test notes", "longText");

test("asks for all fields that Jira requires", async () => {
  backend.transitions = [
    {
      to: STATUSES[2],
      needsInput: false,
      optional: [],
      hasUnknownForm: false,
      resolutions: [DONE],
      fields: [REVIEWER, SEVERITY, NOTES],
    },
  ];
  backend.options = { [SEVERITY.id]: [{ id: "1", name: "Harmless" }] };
  const user = await renderApp();

  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  const form = within(
    await screen.findByRole("dialog", { name: "Change status of DEMO-2 to Done" }),
  );
  await user.click(form.getByRole("button", { name: /^Change status/ }));
  expect(form.getAllByText("Jira requires this.")).toHaveLength(4);
  expect(backend.requests).toEqual([]);

  await user.click(form.getByRole("button", { name: "Resolution: not set, required" }));
  await user.click(await screen.findByRole("option", { name: "Fixed" }));
  await user.click(form.getByRole("button", { name: "Severity: not set, required" }));
  await user.click(await screen.findByRole("option", { name: "Harmless" }));
  await user.click(form.getByRole("button", { name: "Reviewer: not set, required" }));
  await user.click(await screen.findByRole("option", { name: SAM.name }));
  fireEvent(screen.getByRole("dialog", { name: "Reviewer" }), new Event("cancel"));
  await user.click(form.getByRole("textbox", { name: "Test notes" }));
  await user.keyboard("Wear gloves");
  expect(form.queryByText("Jira requires this.")).toBeNull();
  await user.keyboard("{Meta>}{Enter}{/Meta}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const [[id, edit]] = backend.requests as [string, Edit][];
  expect(id).toBe("2");
  expect(edit).toMatchObject({
    field: "status",
    value: {
      ...STATUSES[2],
      resolution: DONE,
      fields: [
        { id: "12", value: { kind: "choices", content: [{ id: "1", name: "Harmless" }] } },
        { id: "11", value: { kind: "people", content: [{ id: SAM.id }] } },
        { id: "13", name: "Test notes", type: "longText" },
      ],
    },
  });
});

const FORM = {
  to: STATUSES[2],
  needsInput: false,
  optional: [],
  hasUnknownForm: false,
  resolutions: [DONE],
  fields: [SEVERITY, NOTES],
};

async function openForm(user: Awaited<ReturnType<typeof renderApp>>) {
  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  return within(await screen.findByRole("dialog", { name: "Change status of DEMO-2 to Done" }));
}
const closeForm = () =>
  fireEvent(screen.getByRole("dialog", { name: /to Done$/ }), new Event("cancel"));

test("brings back an unfinished form until the status has changed", async () => {
  backend.transitions = [FORM];
  backend.options = { [SEVERITY.id]: [{ id: "1", name: "Harmless" }] };
  const user = await renderApp();

  let form = await openForm(user);
  expect(form.queryByRole("button", { name: "Discard" })).toBeNull();
  await user.click(form.getByRole("button", { name: /^Resolution/ }));
  await user.click(await screen.findByRole("option", { name: "Fixed" }));
  await user.click(form.getByRole("textbox", { name: "Test notes" }));
  await user.keyboard("Wear gloves");
  closeForm();
  // It also has to survive a restart.
  await waitFor(() =>
    expect(backend.drafts["status:3 2"]?.status).toMatchObject({
      resolution: DONE,
      fields: [{ id: "13", type: "longText" }],
    }),
  );

  form = await openForm(user);
  form.getByRole("button", { name: "Resolution: Fixed" });
  expect(form.getByRole("textbox", { name: "Test notes" }).textContent).toBe("Wear gloves");
  await user.click(form.getByRole("button", { name: /^Severity/ }));
  await user.click(await screen.findByRole("option", { name: "Harmless" }));
  await user.click(form.getByRole("button", { name: /^Change status/ }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toHaveLength(1);
  await waitFor(() => expect(backend.drafts).toEqual({}));
});

const REASON: FormField = { ...field("14", "Reason", "text"), isRequired: false };

test("changes a status with only optional fields at once", async () => {
  backend.transitions = [{ ...FORM, resolutions: [], fields: [], optional: [REASON] }];
  const user = await renderApp();
  await user.keyboard("s");
  await screen.findByRole("option", { name: /^DoneMore fields/ });
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toEqual([["2", { field: "status", value: STATUSES[2] }]]);
});

test("asks for optional fields on request", async () => {
  backend.transitions = [{ ...FORM, resolutions: [], fields: [], optional: [REASON] }];
  const user = await renderApp();
  await user.keyboard("s");
  await screen.findByRole("option", { name: /^DoneMore fields/ });
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  const form = within(await screen.findByRole("dialog", { name: /to Done$/ }));
  expect(form.queryByText("Jira needs this for the new status.")).toBeNull();
  const optional = within(form.getByRole("region", { name: "Optional" }));
  await user.click(optional.getByRole("button", { name: "Reason: not set" }));
  await user.keyboard("Rain{Enter}");
  await user.click(form.getByRole("button", { name: /^Change status/ }));
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  expect(backend.requests[0]).toMatchObject([
    "2",
    { value: { fields: [{ id: "14", value: { kind: "text", content: "Rain" } }] } },
  ]);
});

test("looks for optional fields that an older version has not saved", async () => {
  backend.transitions = [{ ...FORM, optional: null }];
  backend.onLoad = () => {
    backend.transitions = [{ ...FORM, optional: [REASON] }];
  };
  const user = await renderApp();
  await user.keyboard("s");
  await screen.findByRole("option", { name: /^DoneMore fields/ });
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  await screen.findByRole("button", { name: "Reason: not set" });
});

test("offers optional fields below the required ones without insisting on them", async () => {
  backend.transitions = [{ ...FORM, resolutions: [], fields: [NOTES], optional: [REASON] }];
  const user = await renderApp();
  const form = await openForm(user);
  const optional = within(form.getByRole("region", { name: "Optional" }));
  expect(optional.queryByRole("textbox", { name: "Test notes" })).toBeNull();
  await user.click(form.getByRole("textbox", { name: "Test notes" }));
  await user.keyboard("Works{Meta>}{Enter}{/Meta}");
  await waitFor(() => expect(backend.requests).toHaveLength(1));
});

test("keeps the resolution that was chosen before asking for more", async () => {
  backend.transitions = [{ ...FORM, fields: [], optional: [REASON] }];
  const user = await renderApp();
  await user.keyboard("s");
  await screen.findByRole("option", { name: /^DoneMore fields/ });
  await user.keyboard("{Enter}");
  const picker = await screen.findByRole("dialog", { name: "Resolution for Done" });
  await user.click(within(picker).getByText(/^More fields/));
  const form = within(await screen.findByRole("dialog", { name: /to Done$/ }));
  form.getByRole("button", { name: "Resolution: Fixed" });
  form.getByRole("button", { name: "Reason: not set" });
  expect(backend.requests).toEqual([]);
});

test("opens an unfinished form although nothing in it is required", async () => {
  backend.transitions = [{ ...FORM, resolutions: [], fields: [], optional: [REASON] }];
  const { id, name, type } = REASON;
  const value: FieldValue = { kind: "text", content: "Rain" };
  const status = { ...STATUSES[2], fields: [{ id, name, type, value }] };
  backend.drafts["status:3 2"] = { text: "", status, before: null };
  const user = await renderApp();
  await user.keyboard("s");
  await screen.findByRole("option", { name: /^DoneMore fields/ });
  await user.keyboard("{Enter}");
  await screen.findByRole("button", { name: "Reason: Rain" });
  expect(backend.requests).toEqual([]);
});

test("does not lose an unfinished form with optional fields that cannot be read", async () => {
  backend.transitions = [{ ...FORM, resolutions: [], fields: [], optional: [REASON] }];
  const user = await renderApp();
  backend.draftError = "The disk is busy";
  await user.keyboard("s");
  await screen.findByRole("option", { name: /^DoneMore fields/ });
  await user.keyboard("{Enter}");
  await screen.findByText(/cannot save this form until you change the status/);
  expect(backend.requests).toEqual([]);
});

test("brings back a form from an earlier start of the app", async () => {
  backend.transitions = [FORM];
  backend.options = { [SEVERITY.id]: [{ id: "1", name: "Harmless" }] };
  const { id, name, type } = SEVERITY;
  const value: FieldValue = { kind: "choices", content: [{ id: "1", name: "Harmless" }] };
  const status = { ...STATUSES[2], resolution: DONE, fields: [{ id, name, type, value }] };
  backend.drafts["status:3 2"] = { text: "", status, before: null };
  const user = await renderApp();

  const form = await openForm(user);
  form.getByRole("button", { name: "Resolution: Fixed" });
  form.getByRole("button", { name: "Severity: Harmless" });
});

test("does not replace an unfinished form that cannot be read", async () => {
  backend.transitions = [{ ...FORM, resolutions: [], fields: [NOTES] }];
  const old = { text: "", status: STATUSES[2], before: null };
  backend.drafts["status:3 2"] = old;
  const user = await renderApp();
  backend.draftError = "The disk is busy";

  let form = await openForm(user);
  form.getByText(/cannot save this form until you change the status: The disk is busy/);
  await user.click(form.getByRole("textbox", { name: "Test notes" }));
  await user.keyboard("Works");
  backend.draftError = undefined;
  closeForm();
  expect(backend.drafts["status:3 2"]).toBe(old);

  // Changing the status removes it nevertheless.
  form = await openForm(user);
  await user.click(form.getByRole("textbox", { name: "Test notes" }));
  await user.keyboard("Works{Meta>}{Enter}{/Meta}");
  await waitFor(() => expect(backend.drafts).toEqual({}));
});

test("empties an unfinished form", async () => {
  backend.transitions = [FORM];
  const user = await renderApp();

  let form = await openForm(user);
  await user.click(form.getByRole("textbox", { name: "Test notes" }));
  await user.keyboard("Wear gloves");
  await user.click(form.getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(backend.drafts).toEqual({}));

  form = await openForm(user);
  expect(form.getByRole("textbox", { name: "Test notes" }).textContent).toBe("");
});

test("leaves out what Jira does not ask for any more", async () => {
  backend.transitions = [{ ...FORM, resolutions: [], fields: [NOTES] }];
  const text = (content: string) => ({ kind: "text", content }) as const;
  backend.drafts["status:3 2"] = {
    text: "",
    status: {
      ...STATUSES[2],
      resolution: DONE,
      fields: [
        { id: "12", name: "Severity", type: "text", value: text("High") },
        // It has got another type since then.
        { id: "13", name: "Test notes", type: "text", value: text("Old") },
      ],
    },
    before: null,
  };
  const user = await renderApp();

  const form = await openForm(user);
  expect(form.queryByText(/Severity|Resolution/)).toBeNull();
  await user.click(form.getByRole("textbox", { name: "Test notes" }));
  await user.keyboard("New{Meta>}{Enter}{/Meta}");

  await waitFor(() => expect(backend.requests).toHaveLength(1));
  const [[, edit]] = backend.requests as [string, Extract<Edit, { field: "status" }>][];
  expect(edit.value.resolution).toBeUndefined();
  expect(edit.value.fields).toMatchObject([{ id: "13", type: "longText" }]);
});

const REMARK: FormField = { ...field("15", "Remark", "text"), isRequired: false };
const remark = (content: string): FilledField => {
  const { id, name, type } = REMARK;
  return { id, name, type, value: { kind: "text", content } };
};
const optionalOnly = { ...FORM, resolutions: [], fields: [], optional: [REMARK] };

const REVIEW: Status = { id: "4", name: "Review", category: "inProgress" };

/** Someone else changes the issue, and a sync brings it. */
async function changeMeanwhile(change: Partial<Issue>) {
  backend.issues = (backend.issues as Issue[]).map((issue) =>
    issue.id === "2" ? { ...issue, ...change } : issue,
  );
  await act(() =>
    emit("sync", {
      status: backend.status,
      changed: { issues: ["2"], lists: [{ kind: "mine" }], projects: false },
    }),
  );
}

/** Someone else fills in the field and changes the status. */
async function fillInMeanwhile(fields: FilledField[]) {
  backend.contents["2"] = { ...EMPTY_CONTENT, fields };
  backend.transitions = [{ ...optionalOnly, optional: [] }];
  await changeMeanwhile({ status: REVIEW });
}

async function openOptional(user: Awaited<ReturnType<typeof renderApp>>) {
  await user.keyboard("s");
  await screen.findByRole("option", { name: /^DoneMore fields/ });
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  return within(await screen.findByRole("dialog", { name: /to Done$/ }));
}

test("a form tells what the issue had when it was opened, also after a restart", async () => {
  backend.transitions = [optionalOnly];
  let user = await renderApp();
  let form = await openOptional(user);
  await fillInMeanwhile([remark("From Sam")]);
  await user.click(form.getByRole("button", { name: "Remark: not set" }));
  await user.keyboard("Mine{Enter}");
  closeForm();
  await waitFor(() => expect(backend.drafts["status:3 2"]).toBeDefined());
  expect(await screen.findAllByRole("img", { name: "Review" })).not.toHaveLength(0);

  cleanup();
  user = await renderApp();
  await user.click(await screen.findByText("DEMO-2"));
  // Jira does not ask for the field any more, because it has a value.
  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  form = within(await screen.findByRole("dialog", { name: /to Done$/ }));
  form.getByRole("button", { name: "Remark: Mine" });
  await user.click(form.getByRole("button", { name: /^Change status/ }));

  await waitFor(() => expect(backend.requests).toHaveLength(1));
  expect(backend.requests).toMatchObject([["2", { value: { fields: [remark("Mine")] } }]]);
  expect(backend.before).toEqual([{ field: "status", value: { ...REVIEW, fields: [] } }]);
});

test("a form of an older version does not replace what someone else has filled in", async () => {
  backend.drafts["status:3 2"] = {
    text: "",
    status: { ...STATUSES[2], fields: [remark("Mine")] },
    before: null,
  };
  backend.contents["2"] = { ...EMPTY_CONTENT, fields: [remark("From Sam")] };
  backend.transitions = [{ ...optionalOnly, optional: [] }];
  const user = await renderApp();
  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  const form = within(await screen.findByRole("dialog", { name: /to Done$/ }));
  await user.click(form.getByRole("button", { name: /^Change status/ }));
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  expect(backend.requests).toMatchObject([["2", { value: { fields: [remark("Mine")] } }]]);
  expect(backend.before).toEqual([{ field: "status", value: { ...STATUSES[1], fields: [] } }]);
});

test.each([
  ["details", () => backend.notLoaded.add("2")],
  ["fields", () => (backend.contents["2"] = { ...EMPTY_CONTENT, fields: null })],
])("a form keeps what is filled in while the %s are not loaded", async (_, unload) => {
  backend.drafts["status:3 2"] = {
    text: "",
    status: { ...STATUSES[2], fields: [remark("Mine")] },
    before: null,
    base: [],
  };
  backend.transitions = [{ ...optionalOnly, optional: [] }];
  const user = await renderApp();
  await user.keyboard("s");
  await screen.findByRole("option", { name: "Done" });
  unload();
  await user.click(screen.getByRole("option", { name: "Done" }));
  const form = within(await screen.findByRole("dialog", { name: /to Done$/ }));
  form.getByRole("button", { name: "Remark: Mine" });
});

test("what the user changes elsewhere is nothing that someone else has done", async () => {
  const priority: FormField = { ...field("priority", "Priority", "choice"), isRequired: false };
  backend.transitions = [{ ...optionalOnly, optional: [priority] }];
  backend.options = { priority: [{ id: "1", name: "Highest" }] };
  const user = await renderApp();
  let form = await openOptional(user);
  await user.click(form.getByRole("button", { name: "Priority: not set" }));
  await user.click(await screen.findByRole("option", { name: "Highest" }));
  closeForm();
  await user.keyboard("p");
  await user.click(await screen.findByRole("option", { name: "Low" }));
  await waitFor(() => expect(backend.drafts["status:3 2"].base).toHaveLength(1));

  form = await openOptional(user);
  await user.click(form.getByRole("button", { name: /^Change status/ }));
  await waitFor(() => expect(backend.requests).toHaveLength(2));
  const value = { kind: "choices", content: [{ id: "3", name: "Low" }] };
  expect(backend.before[1]).toMatchObject({ value: { fields: [{ id: "priority", value }] } });
});

test("every picker tells what the field contained when it was opened", async () => {
  const user = await renderApp();
  const { status, assignee, priority } = ISSUES.find(({ id }) => id === "2")!;
  const choose = async (keys: string, option: string | RegExp, meanwhile: Partial<Issue>) => {
    await user.keyboard(keys);
    await screen.findByRole("option", { name: option });
    await changeMeanwhile(meanwhile);
    await user.click(screen.getByRole("option", { name: option }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  };
  await choose("s", "To Do", { status: REVIEW });
  await choose("p", "Low", { priority: backend.priorities[0] });
  await choose("a", SAM.name, { assignee: { id: "kim", name: "Kim Lee" } });
  expect(backend.before).toEqual([
    { field: "status", value: status },
    { field: "priority", value: priority },
    { field: "assignee", value: assignee },
  ]);
});

test("opens Jira for a status that needs more information", async () => {
  backend.transitions = [
    {
      to: STATUSES[2],
      needsInput: true,
      resolutions: [],
      fields: [],
      optional: [],
      hasUnknownForm: false,
    },
  ];
  const user = await renderApp();

  await user.keyboard("s");
  await user.click(await screen.findByText("Opens in Jira"));

  await waitFor(() =>
    expect(backend.opened).toEqual(["https://example.atlassian.net/browse/DEMO-2"]),
  );
  expect(backend.requests).toEqual([]);
});

test("loads the possible statuses of an issue that is only saved in part", async () => {
  backend.notLoaded.add("2");
  const user = await renderApp();

  await user.keyboard("s");
  await screen.findByRole("option", { name: "To Do" });

  expect(backend.loaded).toEqual(["2"]);
});

test("finds out what an unknown form requires before it changes the status", async () => {
  backend.transitions = [
    {
      to: STATUSES[2],
      needsInput: false,
      resolutions: [],
      fields: [],
      optional: [],
      hasUnknownForm: true,
    },
    {
      to: STATUSES[0],
      needsInput: false,
      resolutions: [],
      fields: [],
      optional: [],
      hasUnknownForm: false,
    },
  ];
  backend.loadError = "Could not reach Jira.";
  const user = await renderApp();

  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: /^DoneMore fields/ }));
  await screen.findByText("Could not reach Jira.");
  await user.keyboard("{ArrowDown}{Enter}");
  expect(backend.requests).toEqual([]);
  expect(screen.getByRole("combobox").getAttribute("aria-activedescendant")).toBeNull();

  backend.loadError = undefined;
  backend.onLoad = () => {
    backend.transitions = [
      {
        to: STATUSES[2],
        needsInput: false,
        resolutions: [DONE],
        fields: [],
        optional: [],
        hasUnknownForm: false,
      },
    ];
  };
  await user.keyboard("done");
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(screen.getByRole("option", { name: /^DoneMore fields/ }));
  await screen.findByRole("dialog", { name: "Resolution for Done" });
});

test("forgets a choice that still waits for Jira when the picker closes", async () => {
  backend.transitions = [
    {
      to: STATUSES[0],
      needsInput: false,
      resolutions: [],
      fields: [],
      optional: [],
      hasUnknownForm: false,
    },
    {
      to: STATUSES[2],
      needsInput: false,
      resolutions: [],
      fields: [],
      optional: [],
      hasUnknownForm: true,
    },
  ];
  let answer = () => {};
  backend.onLoad = () => new Promise<void>((resolve) => (answer = resolve));
  const user = await renderApp();

  await user.keyboard("s");
  await user.click(await screen.findByRole("option", { name: "Done" }));
  // Only one choice at a time.
  await user.click(screen.getByRole("option", { name: "To Do" }));
  expect(backend.requests).toEqual([]);
  await user.click(screen.getByRole("dialog"));
  await user.keyboard("a");
  await screen.findByRole("dialog", { name: "Assign DEMO-2" });

  await act(async () => answer());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(backend.requests).toEqual([]);
  screen.getByRole("dialog", { name: "Assign DEMO-2" });
});

test("changes several labels in a row and adds a new one", async () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, labels: ["old"] }));
  const user = await renderApp();

  await user.keyboard("l");
  await screen.findByRole("option", { name: /^old/, checked: true });
  // The next text replaces the last one.
  await user.keyboard("kit{Enter}");
  await screen.findByRole("option", { name: /^kitchen/, checked: true });
  await user.keyboard("tea room{Enter}");
  await screen.findByRole("option", { name: /^tea-room/, checked: true });
  await user.keyboard("old{Enter}{Escape}");

  await waitFor(() => expect(backend.requests).toHaveLength(3));
  const labels = (added: string[], removed: string[]) => [
    "2",
    { field: "labels", value: { added, removed } },
  ];
  expect(backend.requests).toEqual([
    labels(["kitchen"], []),
    labels(["tea-room"], []),
    labels([], ["old"]),
  ]);
});

test("changes the due date by typing, with the arrow keys and with a click", async () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, due: "2027-01-30" }));
  const user = await renderApp();
  const sent = (day: string | null) => ["2", { field: "due", value: day }];
  const isDone = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.keyboard("d");
  await screen.findByText("Sat 30 Jan 2027");
  await user.keyboard("{ArrowRight}{ArrowDown}{Enter}");
  await isDone();
  await user.keyboard("d5 mar 2027{Enter}");
  await isDone();
  await user.keyboard("dsoon{Enter}");
  screen.getByText("Fettle does not know this day");
  await user.clear(screen.getByRole("textbox"));
  await user.click(screen.getByRole("button", { name: "Next month" }));
  await user.click(screen.getByRole("button", { name: "Mon 12 Apr 2027" }));
  await isDone();
  await user.keyboard("d");
  await user.click(screen.getByRole("button", { name: "Remove due date" }));
  await isDone();

  expect(backend.requests).toEqual([
    sent("2027-02-07"),
    sent("2027-03-05"),
    sent("2027-04-12"),
    sent(null),
  ]);
});

test("keeps the calendar and its selection within four-digit years", async () => {
  const user = await renderApp();
  await user.keyboard("d9999-12-31{ArrowDown}{PageDown}");
  screen.getByRole("button", { name: /31 Dec 9999/, pressed: true });
  await user.clear(screen.getByRole("textbox"));
  await user.keyboard("0001-01-01{ArrowUp}{PageUp}{Enter}");
  await waitFor(() =>
    expect(backend.requests).toEqual([["2", { field: "due", value: "0001-01-01" }]]),
  );
});

test("a link to another site is no parent, and the picker says why", async () => {
  const user = await renderApp();
  await user.keyboard("{Shift>}p{/Shift}");
  const dialog = within(await screen.findByRole("dialog", { name: "Change parent of DEMO-2" }));
  await user.paste("https://pot.atlassian.net/browse/DEMO-4");
  await dialog.findByText("This link leads to another Jira site, pot.atlassian.net.");
  await user.keyboard("{Enter}");
  expect(dialog.queryByRole("option")).toBeNull();

  // A lookalike and the own site find nothing either, as before, but not for this reason.
  for (const site of ["example.atlassian.net.example.com", "example.atlassian.net"]) {
    await user.clear(dialog.getByRole("combobox"));
    await user.paste(`https://${site}/browse/DEMO-4`);
    await dialog.findByText("No saved issue of this project fits");
  }
  expect(backend.requests).toEqual([]);
});

test("finds a parent and removes it again", async () => {
  const user = await renderApp();

  await user.keyboard("{Shift>}p{/Shift}");
  await screen.findByRole("dialog", { name: "Change parent of DEMO-2" });
  await user.keyboard("tins");
  await waitFor(() =>
    expect(within(screen.getByRole("dialog")).getAllByRole("option")).toHaveLength(1),
  );
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.keyboard("{Shift>}p{/Shift}");
  await user.click(await screen.findByRole("option", { name: "No parent" }));
  const parent = { id: "4", key: "DEMO-4", summary: "Label the tea tins" };
  await waitFor(() =>
    expect(backend.requests).toEqual([
      ["2", { field: "parent", value: parent }],
      ["2", { field: "parent", value: null }],
    ]),
  );
});

test("does not offer fields that are not loaded", async () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, isComplete: false }));
  const user = await renderApp();

  await user.keyboard("ldp{Shift>}p{/Shift}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("{Enter}");
  await screen.findByRole("button", { name: "In Progress" });
  for (const name of ["Priority", "Labels", "Due date", "Parent", "Reporter"]) {
    expect(screen.queryByText(name)).toBeNull();
  }
});

test("keeps what is typed when Enter has chosen nothing", async () => {
  const user = await renderApp();
  await user.keyboard("a");
  await screen.findByRole("option", { name: /Unassigned/ });
  await user.keyboard("samm{Enter}y");
  expect(screen.getByRole<HTMLInputElement>("combobox").value).toBe("sammy");
});

test("leaves the Enter that confirms an input method alone", async () => {
  const user = await renderApp();
  await user.keyboard("a");
  await user.keyboard("sam");
  await screen.findByRole("option", { name: "Sam Potter" });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", keyCode: 229 });
  expect(backend.requests).toEqual([]);
  screen.getByRole("dialog");
});
