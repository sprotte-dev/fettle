// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import {
  createIssue,
  deleteFilter,
  discardChange,
  findCreatedIssue,
  forgetLogin,
  listChanges,
  listSavedFilters,
  onSync,
  openProjectInJira,
  readIssue,
  readList,
  retryChange,
  saveFilter,
  searchIssues,
  uploadFile,
  type FilterView,
  type RejectedChange,
} from "./backend";
import { blank } from "./create/newIssue";
import { NO_FILTER } from "./shared/filter";
import { backend, ISSUES, ME, plain, SESSION, useBackend } from "./testing";

useBackend();

test("accepts login cleanup but rejects an unknown command", async () => {
  await forgetLogin();
  await expect(invoke("forget_logni")).rejects.toThrow("forget_logni");
});

test("opens only projects known to the current site", async () => {
  backend.session = { ...SESSION, site: "https://tea.atlassian.net" };
  backend.projects = [
    { id: "1", key: "TEA", name: "Tea", isChosen: true, boards: [], releases: [] },
  ];
  await openProjectInJira(SESSION.account!, "1");
  await expect(openProjectInJira(SESSION.account!, "2")).rejects.toBe(
    "This project is no longer in Jira.",
  );
  expect(backend.opened).toEqual(["https://tea.atlassian.net/browse/TEA"]);
});

test("only announces recovered issues that have been loaded", async () => {
  const sync = vi.fn();
  const stop = await onSync(sync);
  const draft = { summary: "Order tea", assignee: ME };
  backend.unfinished = { draft, attempt: {} };
  backend.onFindCreated = () => ({ result: "created", key: "TEA-7", id: null });
  await findCreatedIssue(SESSION.account!);
  expect(sync).not.toHaveBeenCalled();
  expect(backend.unfinished).toEqual({ draft: null, attempt: null });

  backend.unfinished = { draft, attempt: {} };
  backend.onFindCreated = () => ({ result: "created", key: "TEA-7", id: "007" });
  await findCreatedIssue(SESSION.account!);
  stop();
  expect(sync).toHaveBeenCalledOnce();
  expect(sync.mock.calls[0][0].changed).toMatchObject({
    issues: ["007"],
    lists: expect.arrayContaining([{ kind: "mine" }]),
  });
  const { issues } = await readList(SESSION.account!, { kind: "mine" });
  expect(issues[0]).toMatchObject({ ...draft, id: "007", key: "TEA-7" });
});

test.each([true, false])(
  "saves and announces a created issue (isChosen = %s)",
  async (isChosen) => {
    const project = { id: "1", key: "TEA", name: "Tea" };
    backend.projects = [{ ...project, isChosen, boards: [], releases: [] }];
    backend.onCreate = () => ({ result: "created", key: "TEA-77", id: "77" });
    const sync = vi.fn();
    const stop = await onSync(sync);
    const input = {
      ...blank(project),
      project,
      summary: "Order tea",
      kind: { id: "1", name: "Task", isSubtask: false },
      needsReporter: false,
    };
    await createIssue(SESSION.account!, input, false);
    stop();

    const list = { kind: "project", id: project.id } as const;
    const created = expect.objectContaining({ id: "77", key: "TEA-77", project });
    expect(await readIssue(SESSION.account!, "77")).toEqual(created);
    expect((await readList(SESSION.account!, list)).issues).toEqual(isChosen ? [created] : []);
    expect((await readList(SESSION.account!, { kind: "recent" })).issues).toEqual([created]);
    expect(sync).toHaveBeenCalledOnce();
    expect(sync.mock.calls[0][0].changed).toEqual({
      issues: ["77"],
      lists: [{ kind: "recent" }, ...(isChosen ? [list] : [])],
      projects: false,
    });
  },
);

test("matches separate words across the saved key and summary, ignoring case", async () => {
  expect(await searchIssues(SESSION.account!, "DEMO-2 WHISTLE")).toEqual([ISSUES[1]]);
  expect(await searchIssues(SESSION.account!, "DEMO-3 WHISTLE")).toEqual([]);
});

test("deleting a filter leaves the other filters safe from inserts and stale updates", async () => {
  const view: FilterView = { list: { kind: "mine" }, filter: NO_FILTER, names: {} };
  const first = await saveFilter(SESSION.account!, null, "A", view);
  const second = await saveFilter(SESSION.account!, null, "B", view);
  await deleteFilter(SESSION.account!, first);
  const third = await saveFilter(SESSION.account!, null, "C", view);
  expect(third).not.toBe(second);
  await expect(saveFilter(SESSION.account!, first, "Gone", view)).rejects.toBe(
    "This filter does not exist any more.",
  );
  expect(await listSavedFilters(SESSION.account!)).toEqual([
    { id: second, name: "B", view },
    { id: third, name: "C", view },
  ]);
});

test("a stale update cannot overwrite the filter created after deleting the last one", async () => {
  const view: FilterView = { list: { kind: "mine" }, filter: NO_FILTER, names: {} };
  const first = await saveFilter(SESSION.account!, null, "A", view);
  await deleteFilter(SESSION.account!, first);
  const second = await saveFilter(SESSION.account!, null, "B", view);
  await expect(saveFilter(SESSION.account!, first, "Gone", view)).rejects.toBe(
    "This filter does not exist any more.",
  );
  expect(second).toBeGreaterThan(first);
  expect(await listSavedFilters(SESSION.account!)).toEqual([{ id: second, name: "B", view }]);
});

test.each([
  { edit: { field: "comment", value: { body: plain("Hello") } }, waiting: 4 },
  { edit: { field: "summary", value: "Hello" }, waiting: 3 },
] as const)(
  "retry and discard target the requested $edit.field change",
  async ({ edit, waiting }) => {
    const change: RejectedChange = {
      id: 7,
      issueId: "2",
      issueKey: "DEMO-2",
      edit,
      before: null,
      reason: "Too long",
      isConflict: false,
      isIncomplete: false,
      hasArrived: false,
    };
    backend.changes = {
      waiting: 2,
      rejected: [change, { ...change, id: 8 }, { ...change, id: 9 }],
    };
    await retryChange(SESSION.account!, 8);
    await retryChange(SESSION.account!, 8);
    expect(await listChanges(SESSION.account!)).toEqual({
      waiting: 3,
      rejected: [change, { ...change, id: 9 }],
    });
    await discardChange(SESSION.account!, 9);
    expect(await listChanges(SESSION.account!)).toEqual({ waiting: 3, rejected: [change] });
    await retryChange(SESSION.account!, 7);
    // Retried summaries replace one another. Each comment is a separate change.
    expect(await listChanges(SESSION.account!)).toEqual({ waiting, rejected: [] });
  },
);

test("counts bytes and preserves a character split between upload parts", async () => {
  const content = "x".repeat(4 * 1024 * 1024 - 1) + "éé";
  const file = new File([content], "tea.txt");
  const progress = vi.fn();
  await uploadFile(SESSION.account!, "2", file, file.name, progress);
  expect(progress).toHaveBeenCalledWith(0.5);
  expect(backend.attached[0][2].slice(-3)).toBe("xéé");
});
