// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Content, Field, FieldOption, FieldValue, FormField } from "../backend";
import {
  backend,
  EMPTY_CONTENT,
  finishSync,
  ME,
  plain,
  renderApp,
  SAM,
  useBackend,
} from "../testing";

useBackend();

const REVIEWERS = field("customfield_1", "Reviewers", "people");
const SEVERITY = field("customfield_2", "Severity", "choice");
const NOTES = field("customfield_3", "Test notes", "longText");

function field(id: string, name: string, type: Field["type"], isRequired = false): FormField {
  return { id, name, type, isRequired };
}

const day = (content: string): FieldValue => ({ kind: "date", content });

/** Opens an issue with these fields, of which some have a value. */
async function open(...fields: [FormField, FieldValue?][]) {
  const filled = fields.flatMap(([{ id, name, type }, value]) =>
    value ? { id, name, type, value } : [],
  );
  const form = { fields: fields.map(([field]) => field), canEdit: true, isGeneral: false };
  backend.contents["2"] = { ...EMPTY_CONTENT, fields: filled, form } satisfies Content;
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByRole("region", { name: "Activity" });
  return user;
}

/** Starts to change a field with a click on its value. */
async function change(user: Awaited<ReturnType<typeof open>>, name: string) {
  const value = screen.getByText(name, { selector: "dt" }).nextSibling as HTMLElement;
  await user.click(within(value).getByRole("button"));
}

/** What the app has sent for the issue, without the field that it is about. */
const sent = () =>
  (backend.requests as [string, { value: Partial<Field> }][]).map(([, { value }]) => {
    const { id: _id, name: _name, type: _type, ...rest } = value;
    return rest;
  });

test("adds and removes reviewers one by one and shows them at once", async () => {
  const user = await open([REVIEWERS, { kind: "people", content: [SAM] }]);
  await change(user, "Reviewers");

  await user.click(await screen.findByRole("option", { name: /Demo Person/ }));
  await user.click(screen.getByRole("option", { name: /Sam Potter/ }));

  expect(sent()).toEqual([
    { added: [ME], removed: [] },
    { added: [], removed: [SAM] },
  ]);
  await user.keyboard("{Escape}");
  const value = screen.getByText("Reviewers", { selector: "dt" }).nextSibling;
  expect(value?.textContent).toBe(ME.name);
});

test("finds people that Fettle does not know yet", async () => {
  const alex = { id: "alex", name: "Alex Kim" };
  backend.onFindPeople = (query) => (query === "alex@" ? [alex] : []);
  const user = await open([field("customfield_1", "QA engineer", "person"), undefined]);
  await user.click(screen.getByRole("button", { name: "Show 1 more field" }));
  await change(user, "QA engineer");

  await user.keyboard("alex@");
  await screen.findByRole("option", { name: "Alex Kim" });
  await user.keyboard("{Enter}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent()).toEqual([{ value: { kind: "people", content: [alex] } }]);
});

test("chooses another option or none with the keyboard, from any list", async () => {
  backend.options[SEVERITY.id] = [
    { id: "1", name: "Harmless" },
    { id: "2", name: "Critical" },
  ];
  const user = await open([
    SEVERITY,
    { kind: "choices", content: [{ id: "1", name: "Harmless" }] },
  ]);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("region", { name: "Open issue" })).toBeNull();

  await user.keyboard("{Shift>}F{/Shift}");
  const fields = await screen.findByRole("dialog", { name: "Change a field of DEMO-2" });
  await within(fields).findByRole("option", { name: /^Severity ?Harmless/ });
  await user.keyboard("sev{Enter}");
  await screen.findByRole("option", { name: "Critical" });
  expect(screen.queryByRole("option", { name: "Harmless" })).toBeNull();
  await user.keyboard("crit{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.keyboard("{Shift>}F{/Shift}");
  await screen.findByRole("option", { name: /^Severity ?Critical/ });
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("option", { name: "None" }));
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()).toEqual([
    { value: { kind: "choices", content: [{ id: "2", name: "Critical" }] } },
    { value: null },
  ]);
});

test("offers the options below others and never to empty a required field", async () => {
  const tea = field("customfield_4", "Kind of tea", "cascade", true);
  const green = { id: "1", name: "Green tea" };
  const sencha = { id: "2", name: "Sencha" };
  backend.options[tea.id] = [{ ...green, below: [sencha, { id: "3", name: "Matcha" }] }];
  const user = await open([tea, { kind: "choices", content: [green, sencha] }]);
  await change(user, "Kind of tea");

  await screen.findByRole("option", { name: "Green tea › Matcha" });
  const names = screen.getAllByRole("option").map(({ textContent }) => textContent);
  expect(names).toEqual(expect.arrayContaining(["Green tea", "Green tea › Matcha"]));
  expect(names).not.toContain("None");
  await user.keyboard("matcha{Enter}");

  await waitFor(() =>
    expect(sent()).toEqual([
      { value: { kind: "choices", content: [green, { id: "3", name: "Matcha" }] } },
    ]),
  );
});

test("explains why there is nothing to choose without a connection", async () => {
  backend.onFindOptions = () => Promise.reject("Could not reach Jira.");
  const user = await open(
    [field("customfield_5", "Sprint", "sprint"), undefined],
    [field("customfield_6", "Tags", "labels"), undefined],
  );
  await user.click(screen.getByRole("button", { name: "Show 2 more fields" }));
  await change(user, "Sprint");
  expect((await screen.findByRole("alert")).textContent).toBe("Could not reach Jira.");
  await user.keyboard("{Escape}");

  // A new label needs no list.
  await change(user, "Tags");
  await screen.findByText("Type to add the first one");
  await user.keyboard("very loose{Enter}");
  await waitFor(() =>
    expect(sent()).toEqual([{ added: [{ id: "very-loose", name: "very-loose" }], removed: [] }]),
  );
});

test("accepts only what fits the field", async () => {
  const points = field("customfield_7", "Story points", "number");
  const manual = field("customfield_8", "Manual", "url", true);
  const user = await open(
    [points, { kind: "number", content: 3 }],
    [manual, { kind: "url", content: "https://example.com/tea" }],
  );
  await change(user, "Story points");
  await user.keyboard("many{Enter}");
  expect(screen.getByRole("alert").textContent).toBe("This is not a number.");
  await user.keyboard("{Backspace>4/}2,5{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(screen.getByRole("button", { name: "Change Manual" }));
  await user.keyboard("{Backspace}{Enter}");
  await screen.findByText("Jira requires a value for Manual.");
  await user.keyboard("example.com/kettle{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(sent()).toEqual([
    { value: { kind: "number", content: 2.5 } },
    { value: { kind: "url", content: "https://example.com/kettle" } },
  ]);
});

test("changes estimates and keeps the time that was spent", async () => {
  const times = { estimate: "2d", remaining: "1d", spent: "4h" };
  const user = await open([
    field("timetracking", "Time tracking", "timeTracking"),
    { kind: "timeTracking", content: times },
  ]);
  await change(user, "Time tracking");
  const estimate = screen.getByRole("textbox", { name: "Estimated" });
  await user.clear(estimate);
  await user.type(estimate, "3 days{Enter}");
  expect(screen.getByRole("alert").textContent).toBe('Write times like "2d 4h".');
  await user.clear(estimate);
  await user.type(estimate, "3d");
  await user.clear(screen.getByRole("textbox", { name: "Left" }));
  await user.keyboard("{Enter}");

  await screen.findByText("3d estimated, 4h spent");
  expect(sent()).toEqual([
    { value: { kind: "timeTracking", content: { ...times, estimate: "3d", remaining: "0m" } } },
  ]);
});

test("chooses a day together with a time", async () => {
  const iso = new Date("2027-01-31T14:30").toISOString();
  const user = await open([
    field("customfield_9", "Tested on", "dateTime"),
    { kind: "time", content: iso },
  ]);
  await change(user, "Tested on");
  fireEvent.change(screen.getByLabelText("Time"), { target: { value: "16:15" } });
  await user.click(screen.getByRole("button", { name: "Mon 1 Feb 2027" }));

  await waitFor(() =>
    expect(sent()).toEqual([
      { value: { kind: "time", content: new Date("2027-02-01T16:15").toISOString() } },
    ]),
  );
});

test("writes a long text in the page and keeps it as a draft", async () => {
  const user = await open([NOTES, undefined]);
  await user.click(screen.getByRole("button", { name: "Show 1 more field" }));
  await change(user, "Test notes");
  const section = await screen.findByRole("region", { name: "Test notes" });
  await within(section).findByRole("textbox", { name: "Test notes" });
  await user.keyboard("Mind the steam");
  await waitFor(() => expect(Object.keys(backend.drafts)).toEqual([`${NOTES.id} 2`]));

  await user.keyboard("{Meta>}{Enter}{/Meta}");

  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()).toEqual([{ value: { kind: "longText", content: plain("Mind the steam") } }]);
  expect(backend.before[0]).toMatchObject({ field: "field", value: { value: null } });
  await waitFor(() => expect(within(section).queryByRole("textbox")).toBeNull());
  within(section).getByText("Mind the steam");
});

test("knows what a field contained before a sync brought in the change of someone else", async () => {
  const order = field("customfield_10", "Order number", "text");
  const user = await open([order, { kind: "text", content: "old" }]);
  await change(user, "Order number");
  await user.keyboard("mine");
  const theirs = { ...order, value: { kind: "text" as const, content: "theirs" } };
  backend.contents["2"] = { ...backend.contents["2"], fields: [theirs] };
  await finishSync({ changed: { issues: ["2"] } });
  await screen.findByText("theirs");
  await user.keyboard("{Enter}");

  await waitFor(() => expect(sent()).toEqual([{ value: { kind: "text", content: "mine" } }]));
  expect(backend.before[0]).toMatchObject({ value: { value: { content: "old" } } });
});

test("changes nothing when the text stays the same", async () => {
  const order = field("customfield_10", "Order number", "text");
  const user = await open([order, { kind: "text", content: "old" }]);
  await change(user, "Order number");
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sent()).toEqual([]);
});

test("keeps an unfinished text in sight when the issue loses its field", async () => {
  const user = await open([NOTES, undefined]);
  await user.click(screen.getByRole("button", { name: "Show 1 more field" }));
  await change(user, "Test notes");
  await screen.findByRole("textbox", { name: "Test notes" });
  await user.keyboard("Mind the steam");

  const form = { fields: [], canEdit: true, isGeneral: false };
  backend.contents["2"] = { ...backend.contents["2"], form };
  await finishSync({ changed: { issues: ["2"] } });

  await user.keyboard(" again");
  const editor = screen.getByRole("textbox", { name: "Test notes" });
  expect(editor.textContent).toBe("Mind the steam again");
  await user.keyboard("{Escape}");
  const section = screen.getByRole("region", { name: "Test notes" });
  within(section).getByText("Mind the steam again");
  screen.getByRole("button", { name: "Unsent text" });
});

test("shows the choices however early the user types", async () => {
  let answer = (_: { id: string; name: string }[]) => {};
  backend.onFindOptions = () => new Promise((resolve) => (answer = resolve));
  const user = await open([field("customfield_5", "Sprint", "sprint"), undefined]);
  await user.click(screen.getByRole("button", { name: "Show 1 more field" }));
  await change(user, "Sprint");
  await user.keyboard("ear");
  answer([
    { id: "1", name: "Earl Grey" },
    { id: "2", name: "Oolong" },
  ]);

  await screen.findByRole("option", { name: "Earl Grey" });
  expect(screen.queryByRole("option", { name: "Oolong" })).toBeNull();
});

test("recovers once Jira answers again", async () => {
  backend.onFindOptions = () => Promise.reject("Could not reach Jira.");
  const user = await open([field("customfield_11", "Approvers", "group"), undefined]);
  await user.click(screen.getByRole("button", { name: "Show 1 more field" }));
  await change(user, "Approvers");
  await screen.findByRole("alert");

  backend.onFindOptions = async () => [{ id: "1", name: "Tea tasters" }];
  await user.keyboard("tast");
  await screen.findByRole("option", { name: "Tea tasters" });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("offers unreleased versions first and learns when one was released", async () => {
  const [autumn, winter, spring] = ["Autumn", "Winter", "Spring"].map((name) => ({
    id: name,
    name,
  }));
  backend.options.fixVersions = [
    { ...autumn, isReleased: true },
    { ...winter, isReleased: false },
    { ...spring, isReleased: false },
  ];
  let answer = (_: FieldOption[]) => {};
  backend.onFindOptions = () => new Promise((resolve) => (answer = resolve));
  const user = await open([
    field("fixVersions", "Fix versions", "versions"),
    { kind: "choices", content: [autumn] },
  ]);
  await change(user, "Fix versions");
  const namesIn = (section: string) =>
    within(screen.getByRole("group", { name: section }))
      .getAllByRole("option")
      .map(({ textContent }) => textContent);

  await screen.findByRole("option", { name: "Winter" });
  expect(namesIn("Unreleased")).toEqual(["Winter", "Spring"]);
  expect(namesIn("Released")).toEqual(["Autumn✓"]);
  await user.keyboard("{ArrowDown}");

  answer([
    { ...autumn, isReleased: true },
    { ...winter, isReleased: true },
    { ...spring, isReleased: false },
  ]);
  await waitFor(() => expect(namesIn("Released")).toEqual(["Autumn✓", "Winter"]));
  await user.keyboard("{Enter}");
  expect(sent()).toEqual([{ added: [spring], removed: [] }]);
});

test("changes and empties a day", async () => {
  const user = await open([field("customfield_6", "Delivery", "date"), day("2027-01-31")]);
  await change(user, "Delivery");
  await user.keyboard("1 feb 2027{Enter}");
  await waitFor(() => expect(sent()).toEqual([{ value: day("2027-02-01") }]));

  await change(user, "Delivery");
  await user.keyboard("none{Enter}");
  await waitFor(() => expect(sent().at(-1)).toEqual({ value: null }));
});

test("keeps a day that must not be empty", async () => {
  const user = await open([field("customfield_6", "Delivery", "date", true), day("2027-01-31")]);
  await change(user, "Delivery");
  await user.keyboard("none{Enter}");
  expect(screen.getByRole("dialog")).toBeDefined();
  expect(sent()).toEqual([]);
});
