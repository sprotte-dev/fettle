// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Board } from "../backend";
import type { Grouping } from "../lists/arrange";
import { backend, openIssue, renderApp, SESSION, useBackend } from "../testing";
import { NO_FILTER } from "./filter";
import { isText, parseSaved } from "./parseSaved";

useBackend();

const save = (key: string, value: string) =>
  localStorage.setItem(`${SESSION.account} ${key}`, value);

const BOARD: Board = {
  id: "1",
  name: "Kitchen board",
  projectId: "1",
  kind: "kanban",
  columns: [
    { name: "Open", statusIds: ["1"] },
    { name: "Doing", statusIds: ["2"] },
    { name: "Finished", statusIds: ["3"] },
  ],
  sprints: [],
  swimlanes: null,
};

const PROJECT = {
  id: "1",
  key: "DEMO",
  name: "Kitchen",
  isChosen: true,
  boards: [],
  releases: [],
};

async function openBoard() {
  backend.projects = [{ ...PROJECT, boards: [BOARD] }];
  backend.boards = [BOARD];
  backend.lists["board:1"] = ["1", "2", "3"];
  const user = await renderApp();
  await user.click(screen.getByRole("button", { name: BOARD.name }));
  await screen.findByRole("group", { name: "Open, 1" });
}

test("nothing comes from what is damaged or has another form", () => {
  const isNamed = ({ name }: { name: string }) => isText(name);
  for (const saved of [null, "", '{"name":', "null", "5", "[null]", "{}"]) {
    expect(parseSaved(saved, isNamed)).toBeUndefined();
  }
  for (const saved of ["5", "null"]) expect(parseSaved(saved, () => true)).toBeUndefined();
  expect(parseSaved('{"name":"Tea"}', isNamed)).toEqual({ name: "Tea" });
});

const DAMAGED = '{"sort":';
const BOARD_AS_TEXT = '{"sort":"updated","group":"status","isBoard":"false"}';

test.each([DAMAGED, '{"sort":"updated","group":"team"}', '{"sort":"updated"}', BOARD_AS_TEXT])(
  "a list with the arrangement %s starts as usual",
  async (saved) => {
    save("arrangement:mine", saved);
    await renderApp();
    screen.getByRole("button", { name: /^In Progress/ });
  },
);

test("a saved filter with the arrangement of a newer version starts as usual", async () => {
  const arrangement = { sort: "updated", group: "team" as Grouping } as const;
  const view = { list: { kind: "mine" }, filter: NO_FILTER, names: {}, arrangement } as const;
  backend.savedFilters = [{ id: 1, name: "Tea", view }];
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Tea" }));
  await screen.findByRole("heading", { name: "Tea" });
  await screen.findByRole("button", { name: /^In Progress/ });
});

test.each([DAMAGED, '{"status":{"done":true}}'])(
  "a list with the collapsed groups %s shows all",
  async (saved) => {
    save("collapsed:mine", saved);
    await renderApp();
    expect(screen.getAllByRole("option")).toHaveLength(4);
  },
);

test.each([DAMAGED, '[{"name":"Open"}]'])(
  "a board with the hidden columns %s shows all",
  async (saved) => {
    save("hiddenColumns:board:1", saved);
    await openBoard();
    expect(screen.queryByText(/hidden/)).toBeNull();
  },
);

test("a board with the lanes of a newer version has those from Jira", async () => {
  save("lanes:board:1", "team");
  await openBoard();
  expect(screen.getAllByRole("option")).toHaveLength(3);
});

test.each([DAMAGED, "[5]"])("an issue with the main fields %s shows the usual", async (saved) => {
  save("mainFields", saved);
  await openIssue();
  screen.getByRole("button", { name: /^Priority/ });
});

test.each([DAMAGED, '[{"name":"tea.png"}]'])("starts with the uploads %s", async (saved) => {
  save("uploads", saved);
  await renderApp();
  expect(screen.getAllByRole("option")).toHaveLength(4);
});

test.each([DAMAGED, '{"checked":"today"}', '{"isOff":"false"}'])(
  "looks for updates after %s",
  async (saved) => {
    localStorage.setItem("updates", saved);
    backend.canUpdate = true;
    await renderApp();
    await waitFor(() => expect(backend.updateChecks).toBe(1));
  },
);

test.each([DAMAGED, "null"])("creates an issue after %s", async (saved) => {
  localStorage.setItem("create", saved);
  backend.projects = [PROJECT];
  const user = await renderApp();
  await user.keyboard("n");
  await screen.findByRole("dialog");
  expect(screen.queryByText("Something in Fettle went wrong")).toBeNull();
});
