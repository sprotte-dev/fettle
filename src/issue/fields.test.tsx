// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Content, Field, FieldValue, FilledField } from "../backend";
import { announce } from "../shared/saved";
import {
  attachment,
  backend,
  EMPTY_CONTENT,
  ISSUES,
  ME,
  plain,
  renderApp,
  SAM,
  useBackend,
} from "../testing";

useBackend();

const field = (id: string, name: string, type: Field["type"]): Field => ({ id, name, type });
const filled = (field: Field, value: FieldValue): FilledField => ({ ...field, value });
const form = (...fields: Field[]) => ({
  fields: fields.map((field) => ({ ...field, isRequired: false })),
  canEdit: true,
  isGeneral: false,
});

const REVIEWER = field("customfield_7", "Reviewer", "people");
const SEVERITY = field("customfield_8", "Severity", "choice");
const NOTES = field("customfield_9", "Test notes", "longText");

async function open(content: Partial<Content>) {
  backend.contents["2"] = { ...EMPTY_CONTENT, ...content };
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByRole("region", { name: "Activity" });
  return user;
}

/** The text next to the name of a field. */
const valueOf = (name: string) => screen.getByText(name, { selector: "dt" }).nextSibling;

test("shows fields with their name in Jira and long texts below", async () => {
  await open({
    fields: [
      filled(REVIEWER, { kind: "people", content: [ME, SAM] }),
      filled(field("customfield_1", "Kind of tea", "cascade"), {
        kind: "choices",
        content: [
          { id: "1", name: "Green tea" },
          { id: "2", name: "Sencha" },
        ],
      }),
      filled(field("customfield_2", "Story points", "number"), { kind: "number", content: 2.5 }),
      filled(field("customfield_3", "Tested on", "date"), { kind: "date", content: "2027-01-31" }),
      filled(field("customfield_4", "Time tracking", "timeTracking"), {
        kind: "timeTracking",
        content: { estimate: "2d", remaining: "1d", spent: null },
      }),
      filled(NOTES, { kind: "longText", content: plain("Mind the steam") }),
    ],
    form: { fields: [], canEdit: false, isGeneral: false },
  });

  expect(valueOf("Reviewer")?.textContent).toBe(`${ME.name}${SAM.name}`);
  expect(valueOf("Kind of tea")?.textContent).toBe("Green tea › Sencha");
  expect(valueOf("Story points")?.textContent).toBe("2.5");
  expect(valueOf("Tested on")?.textContent).toBe("Sun 31 Jan 2027");
  expect(valueOf("Time tracking")?.textContent).toBe("2d estimated, 1d left");
  within(screen.getByRole("region", { name: "Test notes" })).getByText("Mind the steam");
  expect(screen.queryByRole("button", { name: /more field/ })).toBeNull();
});

const HARMLESS: FieldValue = { kind: "choices", content: [{ id: "1", name: "Harmless" }] };

test("shows empty and unused fields only on request", async () => {
  const template = filled(field("customfield_1", "Template", "longText"), {
    kind: "longText",
    content: plain("Fill me in"),
  });
  const user = await open({
    fields: [filled(SEVERITY, HARMLESS), template],
    form: form(REVIEWER, NOTES),
  });
  expect(screen.queryByText("Severity")).toBeNull();
  expect(screen.queryByText("Fill me in")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Show 4 more fields" }));

  expect(valueOf("Severity")?.textContent).toBe("Harmless");
  expect(valueOf("Template")?.textContent).toBe("Fill me in");
  expect(valueOf("Reviewer")?.textContent).toBe("None");
  expect(valueOf("Test notes")?.textContent).toBe("None");
  await user.click(screen.getByRole("button", { name: "Show fewer fields" }));
  expect(screen.queryByText("Reviewer")).toBeNull();
});

test("shows the files of a long text that is not in use", async () => {
  const media = { type: "media", attrs: { id: "uuid", type: "file", alt: "kettle.png" } };
  const template = filled(field("customfield_1", "Template", "longText"), {
    kind: "longText",
    content: { type: "doc", content: [{ type: "mediaSingle", content: [media] }] },
  });
  const kettle = { ...attachment("7", "kettle.png"), mediaId: "uuid" };
  const user = await open({ attachments: [kettle], fields: [template] });

  await user.click(screen.getByRole("button", { name: "Show 1 more field" }));

  const value = valueOf("Template") as HTMLElement;
  expect(value.querySelector("img")).not.toBeNull();
});

test("hides nothing that the user only must not change", async () => {
  const version = filled(field("fixVersions", "Fix versions", "versions"), {
    kind: "choices",
    content: [{ id: "1", name: "Winter" }],
  });
  const reviewer = filled(REVIEWER, { kind: "people", content: [SAM] });
  const user = await open({ fields: [reviewer, version], form: form() });
  screen.getByText("Fix versions");
  screen.getByText("Reviewer");

  // Nothing at all can be changed in the next one.
  backend.contents["4"] = {
    ...EMPTY_CONTENT,
    fields: [filled(SEVERITY, HARMLESS)],
    form: { fields: [], canEdit: false, isGeneral: false },
  };
  await user.keyboard("j");
  await screen.findByText("Severity");
});

test("leads to Jira for a value that only Jira can show", async () => {
  const devices = field("customfield_7", "Devices", "other");
  const user = await open({ fields: [filled(devices, { kind: "unreadable" })] });

  await user.click(screen.getByRole("button", { name: "Only shown in Jira" }));

  expect(backend.opened).toHaveLength(1);
});

test("loads the fields of an issue that an older version has saved", async () => {
  await open({ fields: null, form: null });

  await expect.poll(() => backend.loaded).toContain("2");
});

test("asks what can be changed without complaining when it fails", async () => {
  backend.loadError = "Could not reach Jira.";
  await open({ fields: [filled(SEVERITY, HARMLESS)], form: null });

  await new Promise((resolve) => setTimeout(resolve, 400));
  screen.getByText("Severity");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("does not ask for a preview what can be changed", async () => {
  backend.contents["2"] = { ...EMPTY_CONTENT, form: null };
  const user = await renderApp();
  await user.keyboard(" ");
  await screen.findByRole("complementary", { name: "Preview of DEMO-2" });

  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(backend.loaded).toEqual([]);
});

const REPORTER = field("reporter", "Reporter", "person");

test("changes the reporter and takes it away where Jira allows it", async () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, reporter: SAM }));
  const user = await open({ fields: [], form: form(REPORTER) });
  // It has a row already.
  expect(screen.queryByRole("button", { name: /more field/ })).toBeNull();

  await user.click(within(valueOf("Reporter") as HTMLElement).getByRole("button"));
  await screen.findByRole("dialog", { name: "Change Reporter of DEMO-2" });
  await user.click(await screen.findByRole("option", { name: /Demo Person/ }));
  await waitFor(() => expect(valueOf("Reporter")?.textContent).toBe(ME.name));

  await user.click(within(valueOf("Reporter") as HTMLElement).getByRole("button"));
  await user.click(await screen.findByRole("option", { name: "None" }));
  await waitFor(() => expect(valueOf("Reporter")?.textContent).toBe("None"));
  const edit = (value: FieldValue | null) => ({ field: "field", value: { ...REPORTER, value } });
  expect(backend.requests).toEqual([
    ["2", edit({ kind: "people", content: [ME] })],
    ["2", edit(null)],
  ]);
});

test("never offers to remove a reporter that Jira requires", async () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, reporter: SAM }));
  const { fields, ...rest } = form(REPORTER);
  const user = await open({
    fields: [],
    form: { ...rest, fields: fields.map((field) => ({ ...field, isRequired: true })) },
  });

  await user.click(within(valueOf("Reporter") as HTMLElement).getByRole("button"));
  await screen.findByRole("option", { name: /Demo Person/ });
  expect(screen.queryByRole("option", { name: "None" })).toBeNull();
});

test("only shows the reporter when the user must not change it", async () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, reporter: SAM }));
  await open({ fields: [], form: form(REVIEWER) });
  const reporter = valueOf("Reporter") as HTMLElement;
  expect(reporter.textContent).toBe(SAM.name);
  expect(within(reporter).queryByRole("button")).toBeNull();
});

test("offers the reporter that Jira still has, whom nobody can assign", async () => {
  const alex = { id: "alex", name: "Alex Kim" };
  backend.issues = ISSUES.map((issue) => ({ ...issue, reporter: ME }));
  backend.options.reporter = [alex, SAM];
  const user = await open({ fields: [], form: form(REPORTER) });

  await user.click(within(valueOf("Reporter") as HTMLElement).getByRole("button"));
  await user.click(await screen.findByRole("option", { name: "Alex Kim" }));
  await waitFor(() => expect(valueOf("Reporter")?.textContent).toBe("Alex Kim"));
});

const QA_TABS = [
  { name: "Field Tab", fields: ["description", REVIEWER.id] },
  { name: "QA", fields: [NOTES.id, SEVERITY.id, "customfield_404"] },
  { name: "Release", fields: ["customfield_404"] },
];
const STEAM = filled(NOTES, { kind: "longText", content: plain("Mind the steam") });
const tabs = () => within(screen.getByRole("group", { name: "Tabs of fields" }));
const tabNamed = (name: string) => tabs().getByRole("button", { name });

test("shows the fields of another tab instead of the description like Jira does", async () => {
  backend.tabs = QA_TABS;
  const user = await open({
    fields: [filled(REVIEWER, { kind: "people", content: [SAM] }), STEAM],
    form: form(REVIEWER, SEVERITY, NOTES),
  });
  // Nobody can see anything in the tab "Release".
  expect(
    tabs()
      .getAllByRole("button")
      .map((tab) => tab.textContent),
  ).toEqual(["Field Tab", "QA"]);
  screen.getByText("Description 2");
  expect(screen.queryByText("Severity")).toBeNull();
  expect(screen.queryByText("Mind the steam")).toBeNull();
  expect(screen.queryByRole("button", { name: /more field/ })).toBeNull();

  await user.click(tabNamed("QA"));

  expect(tabNamed("QA").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText("Description 2")).toBeNull();
  expect(valueOf("Severity")?.textContent).toBe("None");
  within(screen.getByRole("region", { name: "Test notes" })).getByText("Mind the steam");
  // The rest of the page stays.
  screen.getByText("Reviewer");
  expect(valueOf("Status")?.textContent).toContain("In Progress");
  screen.getByRole("region", { name: "Activity" });
});

test("writes an empty text in its tab", async () => {
  backend.tabs = QA_TABS;
  const user = await open({ fields: [], form: form(NOTES) });
  await user.click(tabNamed("QA"));

  await user.click(within(valueOf("Test notes") as HTMLElement).getByRole("button"));

  await screen.findByRole("textbox", { name: "Test notes" });
  expect(tabNamed("QA").getAttribute("aria-pressed")).toBe("true");
});

test("stays on the tab in the next issue that has it", async () => {
  backend.tabs = QA_TABS;
  backend.contents["4"] = { ...EMPTY_CONTENT, form: form(SEVERITY) };
  const user = await open({ fields: [], form: form(SEVERITY) });
  await user.click(tabNamed("QA"));
  const page = screen.getByRole("article");

  await user.keyboard("j");

  await waitFor(() => expect(page.getAttribute("aria-label")).toBe("DEMO-4"));
  await waitFor(() => expect(valueOf("Severity")?.textContent).toBe("None"));
  expect(screen.queryByText("Description 4")).toBeNull();
});

test("goes to the tab of a text to edit it", async () => {
  backend.tabs = QA_TABS;
  const user = await open({ fields: [STEAM], form: form(NOTES) });
  await user.click(tabNamed("QA"));

  await user.keyboard("{Shift>}e{/Shift}");

  await screen.findByRole("textbox", { name: "Description" });
  expect(tabNamed("Field Tab").getAttribute("aria-pressed")).toBe("true");
});

test("keeps an unsent text when the user looks at another tab", async () => {
  backend.tabs = QA_TABS;
  const user = await open({ fields: [STEAM], form: form(NOTES) });
  await user.click(tabNamed("QA"));
  await user.click(screen.getByText("Mind the steam"));
  await user.type(await screen.findByRole("textbox", { name: "Test notes" }), "Hot! ");

  await user.click(tabNamed("Field Tab"));
  expect(screen.queryByRole("textbox", { name: "Test notes" })).toBeNull();
  screen.getByText("Description 2");

  await user.click(await screen.findByRole("button", { name: /Unsent text/ }));
  const editor = await screen.findByRole("textbox", { name: "Test notes" });
  expect(editor.textContent).toContain("Hot!");
  expect(tabNamed("QA").getAttribute("aria-pressed")).toBe("true");
});

test.each(["Test notes", "Description"])("keeps the open %s when the tabs arrive", async (name) => {
  const user = await open({ fields: [STEAM], form: form(NOTES) });
  await user.click(screen.getByText(name === "Description" ? "Description 2" : "Mind the steam"));
  const editor = await screen.findByRole("textbox", { name });

  backend.tabs = QA_TABS;
  await act(() => announce(null, "all"));

  await screen.findByRole("group", { name: "Tabs of fields" });
  expect(screen.getByRole("textbox", { name })).toBe(editor);
});

test("asks for the tabs of an open issue", async () => {
  await open({ fields: [], form: form(SEVERITY) });
  await waitFor(() => expect(backend.askedForTabs).toEqual(["2"]));
});

const line = () => within(screen.getByRole("group", { name: "Main fields" }));
/** What the line contains, without the button behind the values. */
const inLine = () =>
  [...screen.getByRole("group", { name: "Main fields" }).children]
    .slice(0, -1)
    .map(({ textContent }) => textContent.trim());

/** Lists show the reviewer and the severity of every issue. */
function chooseFields(others: Record<string, FieldValue | null>) {
  const chosen = { projectId: null, isChosen: true };
  const DUE = field("duedate", "Due date", "date");
  const PARENT = field("parent", "Parent", "other");
  backend.listFields = [REVIEWER, SEVERITY, DUE, PARENT].map((field) => ({ ...field, ...chosen }));
  const parent = { id: "4", key: "DEMO-4", summary: "Label the tea tins" };
  backend.issues = ISSUES.map((issue) => ({ ...issue, due: "2027-01-31", parent, others }));
}

/** What the user has chosen before. */
const chooseMainFields = (...ids: string[]) =>
  localStorage.setItem("me example.atlassian.net mainFields", JSON.stringify(ids));

test("shows the most important fields in one line, whatever the lists show", async () => {
  chooseFields({ [REVIEWER.id]: { kind: "people", content: [SAM] } });
  const user = await open({ fields: [], form: form(REVIEWER) });

  expect(inLine().slice(1)).toEqual([
    expect.stringMatching(/^Priority /),
    expect.any(String),
    "Due date Sun 31 Jan 2027",
  ]);
  line().getByRole("button", { name: /^Status: / });
  // The list leaves out what the line has.
  const isRepeated = (name: string) =>
    screen.getByText(name, { selector: "dt" }).parentElement!.hasAttribute("data-in-line");
  expect(["Status", "Due date"].map(isRepeated)).toEqual([true, true]);
  expect(["Labels", "Parent", "Updated"].map(isRepeated)).toEqual([false, false, false]);

  await user.click(line().getByRole("button", { name: /^Due date/ }));
  await screen.findByRole("dialog", { name: /due date/i });
});

test("offers to fill in a main field that is empty, if the issue has it", async () => {
  chooseMainFields("labels", "duedate", REVIEWER.id, SEVERITY.id);
  chooseFields({});
  backend.issues = ISSUES.map((issue) => ({ ...issue, labels: [], due: null }));
  const user = await open({ fields: [], form: form(REVIEWER) });
  expect(inLine()).toEqual(["Labels None", "Due date None", "ReviewerNone"]);
  await user.click(line().getByRole("button", { name: /^Reviewer/ }));
  await screen.findByRole("dialog", { name: "Change Reviewer of DEMO-2" });
});

test("keeps the latest value of a list while the page of the issue is outdated", async () => {
  chooseMainFields(REVIEWER.id, SEVERITY.id);
  chooseFields({ [REVIEWER.id]: { kind: "people", content: [SAM] }, [SEVERITY.id]: null });
  const outdated: FieldValue = { kind: "people", content: [ME] };
  await open({
    fields: [filled(REVIEWER, outdated), filled(SEVERITY, HARMLESS)],
    form: form(REVIEWER, SEVERITY),
  });
  expect(inLine()).toEqual(["ReviewerSam Potter", "SeverityNone"]);
});

test("has all of a value that is cut off in a tooltip of the line", async () => {
  const PLACE = field("customfield_11", "Place", "text");
  const text = "The shelf behind the counter, next to the big kettle";
  chooseMainFields(PLACE.id);
  const place = filled(PLACE, { kind: "text", content: text });
  const user = await open({ fields: [place], form: form(PLACE) });
  const tipOf = () => line().getByText(text).closest("[data-tip]")?.getAttribute("data-tip");
  await user.hover(line().getByText(text));
  expect(tipOf()).toBe("Change Place");
  await user.unhover(line().getByText(text));
  const width = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(900);
  onTestFinished(() => width.mockRestore());
  await user.hover(line().getByText(text));
  expect(tipOf()).toBe(text);
});

test("only shows a value in the line when the user must not change it", async () => {
  chooseMainFields(SEVERITY.id);
  await open({
    fields: [filled(SEVERITY, HARMLESS)],
    form: { fields: [], canEdit: false, isGeneral: false },
  });
  expect(inLine()).toContain("SeverityHarmless");
  expect(line().queryByRole("button", { name: /Severity/ })).toBeNull();
});

test("offers to fill in the priority and the assignee in the line", async () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, priority: null, assignee: null }));
  const user = await open({});
  line().getByRole("button", { name: "Unassigned" });
  await user.click(line().getByRole("button", { name: "Priority None" }));
  await screen.findByRole("dialog", { name: /priority/i });
});

test("keeps all fields open in the next issue", async () => {
  const user = await open({ fields: [], form: form(SEVERITY) });
  backend.contents["4"] = { ...EMPTY_CONTENT, form: form(NOTES) };
  const button = line().getByRole("button", { name: "All fields" });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Severity")).toBeNull();

  await user.click(button);
  expect(valueOf("Severity")?.textContent).toBe("None");

  await user.keyboard("j");
  await waitFor(() => expect(valueOf("Test notes")?.textContent).toBe("None"));
  await user.click(line().getByRole("button", { name: "Fewer fields" }));
  expect(screen.queryByText("Test notes")).toBeNull();
});

const picker = () => screen.findByRole("dialog", { name: "Choose main fields" });
const optionsIn = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("option")
    .map(({ textContent }) => textContent);

test("shows the main fields that the user chooses, in that order and apart from the lists", async () => {
  chooseFields({});
  const TESTER = field("customfield_10", "Tester", "person");
  backend.listFields.push({ ...TESTER, projectId: null, isChosen: false });
  const tester = filled(TESTER, { kind: "people", content: [ME] });
  const user = await open({ fields: [tester], form: form(TESTER) });
  await user.click(line().getByRole("button", { name: "All fields" }));
  await user.click(line().getByRole("button", { name: "Choose main fields" }));

  let dialog = await picker();
  const before = optionsIn(dialog);
  expect(before.slice(0, 5)).toEqual(["Status✓", "Priority✓", "Assignee✓", "Due date✓", "Labels"]);
  // It is always in front of the key.
  expect(before).not.toContain("Parent");

  const choose = (name: RegExp) => user.click(within(dialog).getByRole("option", { name }));
  await choose(/^Tester/);
  await choose(/^Updated/);
  await choose(/^Status/);
  await choose(/^Due date/);
  expect(line().queryByRole("button", { name: /^Status/ })).toBeNull();
  const shown = [...screen.getByRole("group", { name: "Main fields" }).children].map(
    ({ textContent }) => textContent,
  );
  expect(shown.slice(2, 4)).toEqual([`Tester${ME.name}`, expect.stringMatching(/^Updated /)]);
  // Nothing moves away from the mouse.
  expect(optionsIn(dialog).map((text) => text?.replace("✓", ""))).toEqual(
    before.map((text) => text?.replace("✓", "")),
  );
  // The lists stay as they are.
  expect(backend.listFields.find(({ id }) => id === TESTER.id)?.isChosen).toBe(false);

  // The next issue has the same ones.
  fireEvent(dialog, new Event("cancel"));
  await user.keyboard("j");
  await waitFor(() => expect(line().queryByText("Tester")).toBeNull());
  expect(line().queryByRole("button", { name: /^Status/ })).toBeNull();
  line().getByText("Updated");

  await user.click(line().getByRole("button", { name: "Choose main fields" }));
  dialog = await picker();
  within(dialog).getByRole("button", { name: "Back to the standard" }).focus();
  await user.keyboard("{Enter}");
  // The button is gone, and typing goes on.
  expect(document.activeElement).toBe(within(dialog).getByRole("combobox"));
  line().getByRole("button", { name: /^Status/ });
  expect(line().queryByText("Tester")).toBeNull();
  expect(within(dialog).queryByRole("button", { name: "Back to the standard" })).toBeNull();
});

test("opens the choice of main fields from the settings", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>},{/Meta}");
  await screen.findByText("Status, Priority, Assignee, Due date");
  await user.click(screen.getByRole("button", { name: "Choose main fields" }));
  await picker();
  expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
});
