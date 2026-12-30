// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { FieldValue, ListField } from "../backend";
import { NO_FILTER } from "../shared/filter";
import { backend, EMPTY_CONTENT, ISSUES, renderApp, SAM, selected, useBackend } from "../testing";

useBackend();

const listField = (id: string, name: string, more: Partial<ListField> = {}): ListField => ({
  id,
  name,
  type: "people",
  projectId: null,
  isChosen: false,
  ...more,
});
const REVIEWER = listField("7", "Reviewer");
const people = (...content: (typeof SAM)[]): FieldValue => ({ kind: "people", content });

const rows = () =>
  screen.getAllByRole("option").map((row) => row.textContent?.match(/DEMO-(\d+)/)?.[1]);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const close = () =>
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));

beforeEach(() => {
  backend.listFields = [
    { ...REVIEWER, isChosen: true },
    listField("8", "Reviewer", { type: "text", projectId: "2" }),
    listField("9", "Story points", { type: "number" }),
  ];
  backend.projects = [
    { id: "2", key: "TEA", name: "Tea shop", isChosen: false, boards: [], releases: [] },
  ];
  backend.issues = [
    { ...ISSUES[0], others: { 7: people(SAM), 9: { kind: "number", content: 3 } } },
    { ...ISSUES[1], others: { 7: null, 9: { kind: "number", content: 5 } } },
    { ...ISSUES[2], others: { 7: people(SAM), 9: null } },
  ];
});

test("shows a field in every row once it is chosen", async () => {
  const user = await renderApp();
  expect(screen.getAllByRole("img", { name: "Sam Potter" })).toHaveLength(2);
  expect(screen.queryByText("Story points 5")).toBeNull();

  await user.keyboard("v");
  await user.keyboard("choose fields{Enter}");
  const dialog = await screen.findByRole("dialog", { name: "Choose fields for lists" });
  expect(
    within(dialog)
      .getAllByRole("option")
      .map(({ textContent }) => textContent),
  ).toEqual(["ReviewerPeople✓", "ReviewerText, only in Tea shop", "Story points"]);
  await user.keyboard("story{Enter}");

  await screen.findByText("Story points 5");
  expect(within(dialog).getByRole("option").ariaChecked).toBe("true");
});

test("shows the chosen fields in the settings and changes them with the keyboard", async () => {
  const user = await renderApp();
  const openFields = async () => {
    await user.keyboard("{Meta>},{/Meta}");
    return screen.findByRole("region", { name: "Lists and boards" });
  };
  within(await openFields()).getByText("Reviewer");

  while (document.activeElement !== button("Choose fields")) await user.tab();
  await user.keyboard("{Enter}");
  await screen.findByRole("dialog", { name: "Choose fields for lists" });
  expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  await user.keyboard("story{Enter}");
  await screen.findByText("Story points 5");
  close();
  within(await openFields()).getByText("Reviewer, Story points");
});

test("says in the settings when no field is chosen", async () => {
  backend.listFields = [REVIEWER];
  const user = await renderApp();
  await user.keyboard("{Meta>},{/Meta}");
  within(await screen.findByRole("region", { name: "Lists and boards" })).getByText(
    "No extra fields",
  );
});

test("finds and saves the issues that someone reviews", async () => {
  const user = await renderApp();
  await user.keyboard("f");
  await user.click(button("Reviewer"));
  await user.click(await screen.findByRole("option", { name: /^Sam Potter/ }));
  close();
  expect(rows()).toEqual(["3", "1"]);
  expect(button("Reviewer Sam Potter")).toBeDefined();

  await user.keyboard("{Meta>}s{/Meta}");
  await user.type(await screen.findByLabelText("Name"), "Sam reviews{Enter}");
  await screen.findByRole("heading", { name: "Sam reviews" });
  expect(backend.savedFilters[0].view).toMatchObject({
    filter: { others: { 7: ["sam"] } },
    names: { "7 sam": "Sam Potter", "field 7": "Reviewer" },
  });
});

test("says when a saved filter needs a field that is not chosen any more", async () => {
  backend.listFields = [REVIEWER];
  backend.savedFilters = [
    {
      id: 1,
      name: "Sam reviews",
      view: {
        list: { kind: "mine" },
        filter: { ...NO_FILTER, others: { 7: ["sam"] } },
        names: { "field 7": "Reviewer" },
      },
    },
  ];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Sam reviews" }));
  await screen.findByRole("heading", { name: "A field of this filter is missing" });

  await user.click(button("Reviewer missing"));
  await user.keyboard("reviewer{Enter}");
  await waitFor(() => expect(button("Reviewer Sam Potter")).toBeDefined());
  close();
  expect(rows()).toEqual(["3", "1"]);
});

test("groups by a chosen field and remembers it", async () => {
  const user = await renderApp();
  await user.keyboard("v");
  await user.keyboard("group by rev{Enter}");
  close();
  expect(screen.getByText("No Reviewer")).toBeDefined();
  expect(rows()).toEqual(["1", "3", "2"]);

  cleanup();
  await renderApp();
  expect(rows()).toEqual(["1", "3", "2"]);
});

test("tells chosen fields with the same name apart", async () => {
  backend.listFields = [
    ...backend.listFields,
    listField("10", "Notes", { type: "text", projectId: "2" }),
    listField("11", "Notes", { type: "number", projectId: "2" }),
  ].map((field) => ({ ...field, isChosen: true }));
  const user = await renderApp();
  await user.keyboard("v");
  const sorts = within(screen.getByRole("group", { name: "Sort by" })).getAllByRole("option");
  const names = sorts.map(({ textContent }) => textContent);
  expect(names.filter((name) => name?.includes("("))).toEqual([
    "Reviewer (People)",
    "Reviewer (TEA)",
    "Notes (Text, TEA)",
    "Notes (Number, TEA)",
  ]);
});

test("changes the parent with its own picker", async () => {
  backend.listFields = [listField("parent", "Parent", { type: "choice", isChosen: true })];
  const parent = { id: "2", key: "DEMO-2", summary: "Descale the kettle" };
  backend.issues = [{ ...ISSUES[0], parent }];
  const user = await renderApp();
  await user.click(screen.getByText("DEMO-2 Descale the kettle"));
  await screen.findByRole("dialog", { name: "Change parent of DEMO-1" });
});

test("changes a chosen field with a click in the row, if Jira allows it", async () => {
  const form = { ...EMPTY_CONTENT.form!, fields: [{ ...REVIEWER, isRequired: false }] };
  backend.contents["1"] = { ...EMPTY_CONTENT, form };
  const user = await renderApp();
  const reviewers = screen.getAllByRole("img", { name: "Sam Potter" });
  await user.click(reviewers[1]);
  await user.click(await screen.findByRole("option", { name: /^Sam Potter/ }));
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  expect(backend.requests[0]).toMatchObject(["1", { field: "entries", value: { removed: [SAM] } }]);
  close();
  await waitFor(() => expect(screen.getAllByRole("img", { name: "Sam Potter" })).toHaveLength(1));

  await user.click(screen.getByRole("img", { name: "Sam Potter" }));
  await screen.findByText("Jira does not let you change Reviewer of DEMO-3 here.");
  expect(selected()).not.toContain("DEMO-3");
});

test("changes the reporter with a click in the row, if Jira allows it", async () => {
  backend.listFields = [listField("reporter", "Reporter", { type: "person", isChosen: true })];
  backend.issues = [{ ...ISSUES[0], reporter: SAM }];
  const form = {
    ...EMPTY_CONTENT.form!,
    fields: [{ id: "reporter", name: "Reporter", type: "person" as const, isRequired: false }],
  };
  backend.contents["1"] = { ...EMPTY_CONTENT, form };
  const user = await renderApp();
  await user.click(screen.getByRole("img", { name: "Sam Potter" }));
  await user.click(await screen.findByRole("option", { name: "None" }));
  await waitFor(() => expect(screen.queryByRole("img", { name: "Sam Potter" })).toBeNull());
  expect(backend.requests).toMatchObject([
    ["1", { field: "field", value: { id: "reporter", value: null } }],
  ]);
});
