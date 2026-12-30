// @vitest-environment jsdom
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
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
  await act(() => announce("all"));

  await screen.findByRole("group", { name: "Tabs of fields" });
  expect(screen.getByRole("textbox", { name })).toBe(editor);
});

test("asks for the tabs of an open issue", async () => {
  await open({ fields: [], form: form(SEVERITY) });
  await waitFor(() => expect(backend.askedForTabs).toEqual(["2"]));
});
