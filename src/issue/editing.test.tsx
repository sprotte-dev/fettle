// @vitest-environment jsdom
import { emit } from "@tauri-apps/api/event";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { Edit } from "../backend";
import { backend, finishSync, ISSUES, openIssue, plain, useBackend } from "../testing";

useBackend();

const SUMMARY: Edit = { field: "summary", value: "Kettle does not whistle" };

const field = (name: string) => screen.getByRole<HTMLTextAreaElement>("textbox", { name });
/** What is in a field with formatting. */
const written = (name: string) => field(name).textContent;

async function editSummary(user: UserEvent, text: string) {
  await user.keyboard("e");
  await user.clear(field("Summary"));
  await user.keyboard(text);
}

test("edits the summary in place", async () => {
  const user = await openIssue();

  await user.click(screen.getByRole("heading", { name: "Kettle does not whistle" }));
  await user.keyboard(" at all{Enter}");

  await screen.findByRole("heading", { name: "Kettle does not whistle at all" });
  expect(backend.requests).toEqual([
    ["2", { field: "summary", value: "Kettle does not whistle at all" }],
  ]);
  expect(backend.before).toEqual([SUMMARY]);
  await waitFor(() => expect(backend.drafts).toEqual({}));
  expect(screen.queryByText("Unsent text")).toBeNull();
  // The keys work again.
  await user.keyboard("j");
  await screen.findByRole("heading", { name: "Label the tea tins" });
});

test("does not send an empty, a too long or an unchanged summary", async () => {
  const user = await openIssue();

  await editSummary(user, "{Enter}");
  await screen.findByText("The summary cannot be empty.");
  await user.click(field("Summary"));
  await user.paste("x".repeat(256));
  await user.keyboard("{Enter}");
  await screen.findByText("Jira allows 255 characters, this has 256.");
  await user.clear(field("Summary"));
  await user.paste("Kettle does not\nwhistle");
  await user.keyboard("{Enter}");

  await screen.findByRole("heading", { name: "Kettle does not whistle" });
  expect(backend.requests).toEqual([]);
  expect(backend.drafts).toEqual({});
});

test("keeps an unfinished summary after Esc and lets the user continue or discard it", async () => {
  const user = await openIssue();
  await editSummary(user, "Kettle leaks{Escape}");

  screen.getByRole("heading", { name: "Kettle does not whistle" });
  screen.getByText("Kettle leaks");
  await user.click(screen.getByRole("button", { name: "Unsent text" }));
  expect(field("Summary").value).toBe("Kettle leaks");

  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(backend.drafts).toEqual({}));
  expect(screen.queryByText("Unsent text")).toBeNull();
});

test("never moves an unfinished text to another issue", async () => {
  const user = await openIssue();
  await editSummary(user, "Kettle leaks");
  await user.click(field("Add a comment"));
  await user.keyboard("Which one?{Escape}j");

  await screen.findByText("Description 4");
  expect(written("Add a comment")).toBe("");
  expect(screen.queryByRole("textbox", { name: "Summary" })).toBeNull();
  expect(screen.queryByText("Unsent text")).toBeNull();
  // Saved at once, without waiting for a pause.
  expect(backend.drafts).toEqual({
    "summary 2": { text: "Kettle leaks", before: SUMMARY },
    "comment 2": { text: "Which one?", document: plain("Which one?"), before: null },
  });

  await user.keyboard("k");
  await screen.findByText("Description 2");
  screen.getByText("Kettle leaks");
  expect(written("Add a comment")).toBe("Which one?");
});

test("keeps unfinished texts and what they were based on after a restart", async () => {
  let user = await openIssue();
  await editSummary(user, "Kettle leaks");
  await waitFor(() => expect(backend.drafts["summary 2"]?.text).toBe("Kettle leaks"));
  cleanup();
  backend.issues = ISSUES.map((issue) => ({ ...issue, summary: "Changed by Sam" }));

  user = await openIssue();
  await user.keyboard("e");
  expect(field("Summary").value).toBe("Kettle leaks");
  await user.keyboard("{Enter}");

  await screen.findByRole("heading", { name: "Kettle leaks" });
  expect(backend.before).toEqual([SUMMARY]);
});

test("saves an unfinished text before the window closes", async () => {
  const user = await openIssue();
  await user.keyboard("cHalf a sen");
  expect(backend.drafts).toEqual({});

  await act(() => emit("tauri://close-requested"));

  await waitFor(() => expect(backend.isClosed).toBe(true));
  expect(backend.drafts["comment 2"].text).toBe("Half a sen");
});

test("saves an unfinished text as soon as Cmd is pressed, because Cmd+Q ends the app at once", async () => {
  const user = await openIssue();
  await user.keyboard("cHalf a sen{Meta>}");
  expect(backend.drafts["comment 2"].text).toBe("Half a sen");
});

function delaySaves() {
  let finish!: () => void;
  backend.onSave = () => new Promise<void>((resolve) => (finish = resolve));
  return () => act(async () => finish());
}

test("keeps what is typed while a text is being saved", async () => {
  const user = await openIssue();
  const finish = delaySaves();

  await user.keyboard("cFirst{Meta>}{Enter}{/Meta}Second");
  await finish();
  await waitFor(() => expect(written("Add a comment")).toBe("Second"));

  await user.keyboard("{Escape}");
  await editSummary(user, "Kettle leaks{Enter} badly");
  await finish();
  await waitFor(() => expect(backend.requests).toHaveLength(2));
  expect(field("Summary").value).toBe("Kettle leaks badly");
  await user.keyboard("{Enter}");
  await finish();
  await waitFor(() =>
    expect(backend.before).toEqual([
      undefined,
      SUMMARY,
      { field: "summary", value: "Kettle leaks" },
    ]),
  );
});

test("closing during a send saves only the rest of the comment", async () => {
  const user = await openIssue();
  const finish = delaySaves();
  await user.keyboard("cFirst{Meta>}{Enter}{/Meta}Second");
  await act(() => emit("tauri://close-requested"));
  expect(backend.isClosed).toBe(false);
  await finish();

  await waitFor(() => expect(backend.isClosed).toBe(true));
  expect(backend.drafts["comment 2"]).toEqual({
    text: "Second",
    document: plain("Second"),
    before: null,
  });
});

test("does not send a comment twice, whatever happens while it is being saved", async () => {
  const user = await openIssue();
  const finish = delaySaves();

  await user.keyboard("cOnly once{Meta>}{Enter}{/Meta}{Escape}jk");
  await screen.findByText("Description 2");
  await user.keyboard("c{Meta>}{Enter}{/Meta}");
  emit("tauri://close-requested");
  await finish();

  await waitFor(() => expect(backend.isClosed).toBe(true));
  expect(backend.requests).toEqual([["2", { field: "comment", value: { body: plain("Only once") } }]]);
  expect(backend.drafts).toEqual({});
});

test("closes the window even if the database gives no answer", async () => {
  const user = await openIssue();
  backend.onSaveDraft = () => new Promise(() => {});
  await user.keyboard("cHalf a sen");
  await act(() => emit("tauri://close-requested"));
  await waitFor(() => expect(backend.isClosed).toBe(true), { timeout: 2000 });
});

test("goes back to a text field that is still open", async () => {
  const user = await openIssue();
  await editSummary(user, "Kettle le");
  await user.click(screen.getByText("Description 2"));
  await user.click(screen.getByRole("button", { name: "Unsent text" }));
  await user.keyboard("aks");
  expect(field("Summary").value).toBe("Kettle leaks");

  screen.getByRole("article", { name: "DEMO-2" }).focus();
  await user.keyboard("e");
  expect(document.activeElement).toBe(field("Summary"));
});

test("a late summary save leaves the new description editor open and focused", async () => {
  const user = await openIssue();
  const finish = delaySaves();
  await editSummary(user, "Kettle leaks{Enter}");
  await user.click(screen.getByText("Description 2"));
  const editor = field("Description");
  await finish();

  await screen.findByRole("heading", { name: "Kettle leaks" });
  expect(document.activeElement).toBe(editor);
});

test("a late summary save leaves the cursor in a comment", async () => {
  const user = await openIssue();
  const finish = delaySaves();
  await editSummary(user, "Kettle leaks{Enter}");
  await user.click(field("Add a comment"));
  await user.keyboard("Half");
  await finish();

  await screen.findByRole("heading", { name: "Kettle leaks" });
  expect(document.activeElement).toBe(field("Add a comment"));
});

test("a late description save leaves a reopened editor for the same field alone", async () => {
  const user = await openIssue();
  const finish = delaySaves();
  await user.keyboard("{Shift>}e{/Shift}!{Meta>}{Enter}{/Meta}{Escape}{Shift>}e{/Shift}");
  const editor = field("Description");
  await finish();

  await waitFor(() => expect(backend.drafts).toEqual({}));
  expect(document.activeElement).toBe(editor);
});

test("leaves an unchanged summary without taking the focus from what was clicked", async () => {
  const user = await openIssue();
  await user.keyboard("e");
  const article = screen.getByRole("article", { name: "DEMO-2" });
  const focus = vi.spyOn(article, "focus");
  await user.click(field("Add a comment"));

  expect(screen.queryByRole("textbox", { name: "Summary" })).toBeNull();
  expect(focus).not.toHaveBeenCalled();
});

test("never replaces an unfinished text that could not be read", async () => {
  backend.drafts["comment 2"] = { text: "Important", before: null };
  backend.draftError = "The disk is busy";
  const user = await openIssue();
  await screen.findByText("Fettle cannot check for an unfinished text: The disk is busy");
  await user.click(field("Add a comment"));
  await user.keyboard("New");
  expect(written("Add a comment")).toBe("");

  backend.draftError = undefined;
  await user.keyboard("{Escape}jk");
  await waitFor(() => expect(written("Add a comment")).toBe("Important"));
});

test("a sync leaves a text alone that the user is writing", async () => {
  const user = await openIssue();
  await editSummary(user, "Kettle le");

  backend.issues = ISSUES.map((issue) => ({ ...issue, summary: "Changed by Sam" }));
  await finishSync({ changed: { issues: ["2"] } });
  await user.keyboard("aks{Enter}");

  await waitFor(() => expect(backend.before).toEqual([SUMMARY]));
  expect(backend.requests).toEqual([["2", { field: "summary", value: "Kettle leaks" }]]);
});

test("edits a description in place", async () => {
  const user = await openIssue();

  await user.keyboard("{Shift>}e{/Shift}");
  expect(written("Description")).toBe("Description 2");
  await user.keyboard("!{Meta>}{Enter}{/Meta}");

  await screen.findByText("Description 2!");
  expect(backend.requests).toEqual([
    ["2", { field: "description", value: plain("Description 2!") }],
  ]);
  expect(backend.before).toMatchObject([{ field: "description", value: { type: "doc" } }]);
  await waitFor(() => expect(backend.drafts).toEqual({}));
});

test("adds a description to an issue without one", async () => {
  backend.descriptions["2"] = null;
  const user = await openIssue();

  await user.click(screen.getByRole("button", { name: /Add a description/ }));
  await user.keyboard("It is quiet");
  await user.click(screen.getByRole("button", { name: /Save/ }));

  await screen.findByText("It is quiet");
  expect(backend.before).toEqual([{ field: "description", value: null }]);
});

test("keeps what it cannot edit when the rest of a description changes", async () => {
  const table = {
    type: "table",
    attrs: { layout: "wide", fromTheFuture: [1, { a: 2 }] },
    content: [{ type: "tableRow", content: [{ type: "tableCell", content: plain("A cell").content }] }],
  };
  const colored = {
    type: "text",
    text: "Below",
    marks: [{ type: "textColor", attrs: { color: "#ff0000" } }],
  };
  const content = [table, { type: "paragraph", content: [colored] }];
  backend.descriptions["2"] = { type: "doc", version: 1, content };
  const user = await openIssue();

  await user.click(screen.getByText("Below"));
  expect(screen.getByRole("textbox", { name: "Description" }).textContent).toBe("A cellBelow");
  await user.keyboard("!{Meta>}{Enter}{/Meta}");

  await waitFor(() => expect(backend.requests).toHaveLength(1));
  const changed = { type: "paragraph", content: [{ ...colored, text: "Below!" }] };
  expect(backend.requests).toEqual([
    [
      "2",
      { field: "description", value: { type: "doc", version: 1, content: [table, changed] } },
    ],
  ]);
});

test("leaves a description that would not stay as it is to Jira", async () => {
  // Nothing like that is known, but it must never get lost.
  const { content } = plain("Odd");
  backend.descriptions["2"] = { type: "document", version: 1, content };
  const user = await openIssue();

  await user.keyboard("{Shift>}e{/Shift}");
  await user.click(await screen.findByRole("button", { name: "Edit in Jira" }));

  await waitFor(() => expect(backend.opened).toHaveLength(1));
  expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
});

test("does not edit an outdated description, but never closes one", async () => {
  const user = await openIssue();
  await user.keyboard("{Shift>}e{/Shift}");
  await user.keyboard("!");

  backend.loadError = "Could not reach Jira.";
  backend.notLoaded.add("2");
  await finishSync({ changed: { issues: ["2"] } });
  await screen.findByText(/Could not reach Jira/);
  expect(written("Description")).toBe("Description 2!");

  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Discard" }));
  await user.keyboard("{Shift>}e{/Shift}");
  expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
});

test("says when an unfinished text cannot be saved, and tries again", async () => {
  const user = await openIssue();
  backend.draftError = "The disk is full";
  await user.keyboard("cToo");
  await screen.findByText("This text is not saved yet: The disk is full");

  backend.draftError = undefined;
  await user.keyboard(" bad");
  await waitFor(() => expect(backend.drafts["comment 2"]?.text).toBe("Too bad"));
  expect(screen.queryByText(/not saved yet/)).toBeNull();
});

test("opens the parent with a click and with a key", async () => {
  const [, kettle, , tins] = ISSUES;
  const parent = { id: tins.id, key: tins.key, summary: tins.summary };
  backend.issues = ISSUES.map((issue) => (issue === kettle ? { ...issue, parent } : issue));
  const user = await openIssue();

  await user.click(screen.getByRole("button", { name: "DEMO-4 Label the tea tins" }));
  await screen.findByRole("article", { name: "DEMO-4" });
  await user.keyboard("{Escape}{Home}{Enter}u");
  await screen.findByRole("article", { name: "DEMO-4" });
});

test("copies the key and the link and opens the issue in Jira", async () => {
  // jsdom has no clipboard items.
  vi.stubGlobal(
    "ClipboardItem",
    class {
      types = ["text/plain"];
      constructor(private readonly data: Record<string, Promise<Blob>>) {}
      getType = (type: string) => this.data[type];
    },
  );
  const user = await openIssue();
  const copied = () => navigator.clipboard.readText();

  await user.keyboard("y");
  await screen.findByText("Copied DEMO-2");
  expect(await copied()).toBe("DEMO-2");
  await user.click(screen.getByRole("button", { name: "Copy link" }));
  await screen.findByText("Copied the link to DEMO-2");
  expect(await copied()).toBe("https://example.atlassian.net/browse/DEMO-2");
  await user.keyboard("o");
  await waitFor(() => expect(backend.opened).toHaveLength(1));
  vi.unstubAllGlobals();
});
