// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import * as api from "../backend";
import { blank, NewIssueStore } from "../create/newIssue";
import { backend, ISSUES, SESSION, STATUSES, useBackend } from "../testing";
import { Drafts } from "./drafts";

useBackend();
afterEach(() => {
  vi.restoreAllMocks();
});

const project = { id: "1", key: "TEA", name: "Tea" };

test("reads only the draft belonging to the account that opened the window", async () => {
  const drafts = new Drafts("previous");
  backend.drafts["comment 2"] = { text: "Other site", before: null };
  backend.drafts["previous comment 2"] = { text: "Tea", before: null };
  await drafts.read("2", "comment");
  expect(drafts.state("2", "comment").draft?.text).toBe("Tea");
});

test("a later saved text supersedes an earlier failed write", async () => {
  const drafts = new Drafts(backend.session.account!);
  await drafts.read("2", "comment");
  vi.spyOn(api, "saveDraft").mockRejectedValueOnce("Disk busy");
  drafts.change("2", "comment", { text: "Old", before: null });
  const first = drafts.flush();
  drafts.change("2", "comment", { text: "New", before: null });
  await Promise.all([first, drafts.flushAll()]);
  expect(backend.drafts["comment 2"].text).toBe("New");
  expect(drafts.state("2", "comment").error).toBeUndefined();
});

test("forgets a draft that cannot be read", async () => {
  const drafts = new Drafts(backend.session.account!);
  backend.drafts["status:3 2"] = { text: "", before: null };
  vi.spyOn(api, "readDraft").mockRejectedValueOnce("Disk busy");
  await drafts.forget("2", "status:3");
  await drafts.flushAll();
  expect(backend.drafts).toEqual({});
  expect(drafts.state("2", "status:3")).toEqual({ draft: null, error: undefined });
});

test("a form only learns about the labels that the user has set elsewhere", async () => {
  const labels = { id: "labels", name: "Labels", type: "choices" } as const;
  const choices = (...names: string[]) => {
    return { kind: "choices" as const, content: names.map((name) => ({ id: name, name })) };
  };
  backend.issues = ISSUES.map((issue) => ({ ...issue, labels: ["theirs", "mine"] }));
  backend.drafts["status:3 2"] = {
    text: "",
    status: { ...STATUSES[2], fields: [{ ...labels, value: choices("form") }] },
    before: null,
    base: [],
  };
  const drafts = new Drafts(backend.session.account!);
  await drafts.follow("2", { field: "labels", value: { added: ["mine"], removed: [] } });
  await drafts.flushAll();
  expect(backend.drafts["status:3 2"].base).toEqual([{ ...labels, value: choices("mine") }]);

  const fields = [{ ...labels, value: choices("mine", "new") }];
  await drafts.follow("2", { field: "status", value: { ...STATUSES[0], fields } });
  await drafts.flushAll();
  expect(backend.drafts["status:3 2"].base).toEqual(fields);
});

test("a later saved issue supersedes an earlier failed write", async () => {
  const store = new NewIssueStore(SESSION.account!);
  await store.begin(blank(project));
  vi.spyOn(api, "saveNewIssue").mockRejectedValueOnce("Disk busy");
  store.change({ summary: "Old" });
  const first = store.flush();
  store.change({ summary: "New" });
  await Promise.all([first, store.flushAll()]);
  expect(backend.unfinished.draft).toMatchObject({ summary: "New" });
  expect(store.read().storageError).toBeUndefined();
});

test("a lost reply restores the submitted draft even when its autosave failed", async () => {
  const store = new NewIssueStore(SESSION.account!);
  await store.begin(blank(project));
  store.change({ summary: "Old" });
  await store.flushAll();
  const draft = { ...blank(project), project, summary: "New" };
  store.change(draft);
  vi.spyOn(api, "saveNewIssue").mockRejectedValueOnce("Disk busy");
  backend.onCreate = () => ({ result: "unknown", reason: "Lost reply" });
  const kind = { id: "1", name: "Bug", isSubtask: false };
  await store.create({ ...draft, kind, needsReporter: false });

  const restarted = new NewIssueStore(SESSION.account!);
  await restarted.load();
  expect(restarted.read()).toMatchObject({ phase: "unknown", draft });
  expect(store.read().storageError).toBeUndefined();
});

async function issueWithFailingAutosave() {
  const store = new NewIssueStore(SESSION.account!);
  await store.begin(blank(project));
  const draft = { ...blank(project), project, summary: "Kettle leaks" };
  store.change(draft);
  const kind = { id: "1", name: "Bug", isSubtask: false };
  const writes = vi.spyOn(api, "saveNewIssue").mockRejectedValueOnce("Disk busy");
  return { store, draft, issue: { ...draft, kind, needsReporter: false }, writes };
}

test.each(["created", "unknown"] as const)(
  "a flush during creation cannot overwrite the %s result with a late autosave",
  async (result) => {
    const save = api.saveNewIssue;
    const { store, draft, issue, writes } = await issueWithFailingAutosave();
    let flushing!: Promise<void>;
    backend.onCreate = () => {
      flushing = store.flushAll();
      return result === "created"
        ? { result, key: "TEA-1", id: "1" }
        : { result, reason: "Lost reply" };
    };
    const creation = store.create(issue);
    writes.mockImplementationOnce(async (account, value) => {
      await creation;
      if (result === "unknown") throw "Disk busy";
      await save(account, value);
    });

    await creation;
    await flushing;
    // The dialog is still loading the created issue and has not called finish().
    const restarted = new NewIssueStore(SESSION.account!);
    await restarted.load();
    if (result === "created") expect(restarted.read().draft).toBeNull();
    else expect(restarted.read()).toMatchObject({ phase: "unknown", draft });
    expect(store.read().storageError).toBeUndefined();
    expect(writes).toHaveBeenCalledTimes(1);
  },
);

test("a flush started first waits for creation to save the draft", async () => {
  const { store, draft, issue } = await issueWithFailingAutosave();
  backend.onCreate = () => ({ result: "unknown", reason: "Lost reply" });

  const flushing = store.flushAll();
  const creation = store.create(issue);
  await flushing;
  expect(store.read().storageError).toBeUndefined();
  expect(backend.unfinished.draft).toEqual(draft);
  await creation;
});

test("a waiting flush retries the autosave if creation fails before saving the draft", async () => {
  const { store, draft, issue } = await issueWithFailingAutosave();
  let flushing!: Promise<void>;
  vi.spyOn(api, "createIssue").mockImplementationOnce(async () => {
    flushing = store.flushAll();
    throw "Could not log in";
  });

  await store.create(issue);
  await flushing;
  expect(backend.unfinished.draft).toEqual(draft);
  expect(store.read().storageError).toBeUndefined();
});
