// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Content, Field, FieldValue, FilledField } from "../backend";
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
  await screen.findByRole("region", { name: "Comments" });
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
