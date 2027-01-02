// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { AdfNode } from "../shared/RichText";
import {
  attachment,
  backend,
  EMPTY_CONTENT,
  ISSUES,
  ME,
  openIssue,
  pause,
  plain,
  renderApp,
  transfer,
  useBackend,
} from "../testing";

useBackend();

beforeEach(() => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, hasCustomers: false }));
});

const field = (name = "Add a comment") => screen.getByRole("textbox", { name });
const send = (user: UserEvent) => user.keyboard("{Meta>}{Enter}{/Meta}");

const paste = (place: HTMLElement, files: File[], text?: string) =>
  fireEvent.paste(place, { clipboardData: transfer(files, text) });
const picture = (name = "image.png") => new File(["tea"], name, { type: "image/png" });

const p = (text: string): AdfNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const shown = (id: string, name: unknown = expect.any(String)) => ({
  type: "mediaSingle",
  attrs: { layout: "align-start" },
  content: [
    {
      type: "media",
      attrs: { type: "file", id, collection: "", alt: name, width: 640, height: 400 },
    },
  ],
});
const edits = () => backend.requests.filter((request) => (request as unknown[])[0] === "2");
const waits = () => screen.queryByText("You can send this text when its picture is attached");

test("puts a pasted picture where the cursor is, and sends the text only with it", async () => {
  const { promise, resume } = pause();
  backend.onSend = () => promise;
  const user = await openIssue();
  await user.keyboard("cFirst");
  paste(field(), [picture()]);
  await user.keyboard("Second");

  await waitFor(() => expect(waits()).not.toBeNull());
  await send(user);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Comment ⌘↵" }).disabled).toBe(true);
  expect(edits()).toEqual([]);

  await resume();
  await waitFor(() => expect(waits()).toBeNull());
  const [[, name]] = backend.attached;
  expect(name).toMatch(/^image-\d{8}-\d{6}-[\da-f]{8}\.png$/);
  await send(user);
  await waitFor(() => expect(edits()).toHaveLength(1));
  const content = [p("First"), shown("media new 0", name), p("Second")];
  expect(edits()).toEqual([
    ["2", { field: "comment", value: { body: { type: "doc", version: 1, content } } }],
  ]);
});

test("puts pictures into a description, a reply and an edited comment", async () => {
  const comment = {
    id: "7",
    parentId: null,
    author: ME,
    created: "2026-12-01T10:00:00Z",
    updated: null,
    body: plain("Mine"),
    isWaiting: false,
    isInternal: false,
  };
  backend.comments["2"] = [comment];
  const user = await openIssue();

  await user.keyboard("{Shift>}E{/Shift}");
  paste(await screen.findByRole("textbox", { name: "Description" }), [picture()]);
  await waitFor(() => expect(backend.attached).toHaveLength(1));
  await waitFor(() => expect(waits()).toBeNull());
  await send(user);
  await waitFor(() => expect(edits()).toHaveLength(1));

  await user.click(screen.getByRole("button", { name: "Edit comment" }));
  paste(await screen.findByRole("textbox", { name: "Edit comment" }), [picture()]);
  await waitFor(() => expect(backend.attached).toHaveLength(2));
  await waitFor(() => expect(waits()).toBeNull());
  await send(user);
  await waitFor(() => expect(edits()).toHaveLength(2));

  await user.click(screen.getByRole("button", { name: `Reply to ${ME.name}` }));
  paste(await screen.findByRole("textbox", { name: "Write a reply" }), [picture()]);
  await waitFor(() => expect(backend.attached).toHaveLength(3));
  await waitFor(() => expect(waits()).toBeNull());
  await send(user);
  await waitFor(() => expect(edits()).toHaveLength(3));

  const sent = JSON.stringify(edits());
  for (const id of [0, 1, 2]) expect(sent).toContain(`"id":"media new ${id}"`);
  expect(sent).not.toContain("fettlePicture");
});

test.each([true, null])(
  "only attaches a picture when the project has or may have customers: %s",
  async (hasCustomers) => {
    backend.issues = ISSUES.map((issue) => ({ ...issue, hasCustomers }));
    const user = await openIssue();
    await user.keyboard("cTea");
    paste(field(), [picture()]);

    await waitFor(() => expect(backend.attached).toHaveLength(1));
    expect(waits()).toBeNull();
    await send(user);
    await waitFor(() => expect(edits()).toHaveLength(1));
    expect(edits()).toMatchObject([["2", { value: { body: plain("Tea") } }]]);
  },
);

test("attaches other files next to a picture, and leaves copied text alone", async () => {
  await openIssue();
  paste(field(), [picture()], "42");
  expect(field().textContent).toBe("42");
  expect(backend.attached).toEqual([]);

  const files = [picture("Tea: für 2.png"), new File(["tea"], "menu.txt")];
  paste(field(), files, "Tea: für 2.png\nmenu.txt");
  await waitFor(() => expect(backend.attached).toHaveLength(2));
  const names = backend.attached.map(([, name]) => name);
  expect(names[0]).toBe("menu.txt");
  // Jira would replace the colon, and then nobody finds the file.
  expect(names[1]).toMatch(/^Tea_ für 2-[\da-f]{8}\.png$/);
  expect(within(field()).getAllByRole("img")).toHaveLength(1);
});

test("keeps the text when the upload fails, and tries again or removes the picture", async () => {
  backend.onSend = () => {
    throw "Could not reach Jira.";
  };
  const user = await openIssue();
  await user.keyboard("cTea");
  paste(field(), [picture()]);
  const report = await screen.findByText(/is not in the text yet: Could not reach Jira\./);
  await user.click(within(report).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(backend.attached).toHaveLength(2));
  // Jira has never got it, so there is nothing to look for.
  expect(backend.requests).toEqual([]);

  await user.click(await screen.findByRole("button", { name: "Remove picture" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(field());
  await send(user);
  await waitFor(() => expect(edits()).toHaveLength(1));
  expect(JSON.stringify(edits())).not.toContain("fettlePicture");
});

test("does not attach a picture twice when the answer of Jira got lost", async () => {
  backend.uploadOutcome = { result: "unconfirmed", reason: "Jira took too long." };
  const user = await openIssue();
  paste(field(), [picture()]);
  const report = await screen.findByText(/is not in the text yet: Jira took too long\./);

  // It has arrived after all.
  const [[, name]] = backend.attached;
  backend.contents["2"] = { ...EMPTY_CONTENT, attachments: [attachment("9", name)] };
  await user.click(within(report).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText(/is not in the text yet/)).toBeNull());
  await user.click(field());
  await send(user);
  await waitFor(() => expect(edits()).toHaveLength(1));
  expect(JSON.stringify(edits())).toContain('"id":"media 9"');
  expect(backend.attached).toHaveLength(1);
});

test("says so when a text cannot show the file, which stays attached", async () => {
  backend.hasMediaIds = false;
  const user = await openIssue();
  await user.keyboard("cTea");
  paste(field(), [picture()]);

  await screen.findByText(/The file is attached to the issue, but Jira does not tell/);
  expect(backend.contents["2"].attachments).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Remove picture" }));
  expect(field().textContent).toBe("Tea");
});

test("finds the picture of an unfinished text after a restart, or says that it is missing", async () => {
  const { promise } = pause();
  backend.onSend = () => promise;
  const user = await openIssue();
  await user.keyboard("cTea");
  paste(field(), [picture()]);
  await waitFor(() => expect(backend.attached).toHaveLength(1));
  await waitFor(() => expect(JSON.stringify(backend.drafts)).toContain("fettlePicture"));
  const [[, name]] = backend.attached;
  cleanup();

  await renderApp();
  await screen.findByText(new RegExp(`${name} upload unconfirmed`));
  await user.keyboard("{Enter}");
  await screen.findByText(/is not in the text yet: Jira does not have the file\./);
  // The text says it, so nothing else has to.
  expect(screen.queryByText(/upload unconfirmed/)).toBeNull();

  backend.contents["2"] = { ...EMPTY_CONTENT, attachments: [attachment("9", name)] };
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText(/is not in the text yet/)).toBeNull());
  await user.click(field());
  await send(user);
  await waitFor(() => expect(edits()).toHaveLength(1));
  expect(JSON.stringify(edits())).toContain('"id":"media 9"');
});

test("a picture never gets into the text of another issue", async () => {
  const { promise, resume } = pause();
  backend.onSend = () => promise;
  const user = await openIssue();
  await user.keyboard("c");
  paste(field(), [picture()]);
  await waitFor(() => expect(backend.attached).toHaveLength(1));
  await user.keyboard("{Escape}j");
  await screen.findByText("Description 4");
  await resume();
  await waitFor(() => expect(backend.contents["2"]?.attachments).toHaveLength(1));
  expect(field().textContent).toBe("");
  expect(waits()).toBeNull();

  await user.keyboard("k");
  await screen.findByText("Description 2");
  await waitFor(() => expect(waits()).toBeNull());
  await user.keyboard("c");
  await send(user);
  await waitFor(() => expect(edits()).toHaveLength(1));
  expect(JSON.stringify(edits())).toContain('"id":"media new 0"');
});

test("undoing and redoing a picture never brings back an unfinished one", async () => {
  const user = await openIssue();
  await user.keyboard("cTea");
  paste(field(), [picture()]);
  await waitFor(() => expect(JSON.stringify(backend.drafts)).toContain("media new 0"));

  await user.keyboard("{Meta>}z{/Meta}");
  expect(within(field()).queryByRole("img")).toBeNull();
  await user.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
  within(field()).getByRole("img");
  expect(waits()).toBeNull();
});

/** jsdom has no layout, so the test says what is below the mouse, which is at its end. */
function hold(place: HTMLElement, files: File[], text?: string) {
  const dataTransfer = { ...transfer(files, text), dropEffect: "none" };
  document.elementFromPoint = () => place;
  document.caretRangeFromPoint = () => {
    const range = document.createRange();
    range.selectNodeContents(place);
    range.collapse();
    return range;
  };
  fireEvent.dragOver(place, { dataTransfer });
  return () => fireEvent.drop(place, { dataTransfer });
}
const cover = () => screen.queryByText("Drop to attach to DEMO-2");

test("puts a dropped picture at the line that shows where it goes", async () => {
  const user = await openIssue();
  await user.keyboard("cFirst{Enter}Second");
  const [first] = field().querySelectorAll("p");
  const drop = hold(first, [picture()]);
  expect(cover()).toBeNull();
  expect(first.nextElementSibling?.className).toContain("drop-line");
  drop();
  expect(field().querySelector(".drop-line")).toBeNull();

  await waitFor(() => expect(JSON.stringify(backend.drafts)).toContain("media new 0"));
  await send(user);
  await waitFor(() => expect(edits()).toHaveLength(1));
  const content = [p("First"), shown("media new 0"), p("Second")];
  expect(edits()).toMatchObject([["2", { value: { body: { content } } }]]);
  expect(backend.attached).toHaveLength(1);
});

test("attaches what is dropped on a text that it cannot be in", async () => {
  await openIssue();
  hold(field(), [new File(["tea"], "menu.txt", { type: "text/plain" })], "menu.txt")();
  await waitFor(() => expect(backend.attached).toEqual([["2", "menu.txt", "tea"]]));
  expect(field().textContent).toBe("");
  cleanup();

  backend.issues = ISSUES.map((issue) => ({ ...issue, hasCustomers: null }));
  await openIssue();
  const drop = hold(field(), [picture()], "image.png");
  expect(cover()).not.toBeNull();
  drop();
  await waitFor(() => expect(backend.attached).toHaveLength(2));
  expect(field().textContent).toBe("");
});

test("puts a picture beside a table, which React draws", async () => {
  const cell = { type: "tableCell", content: [p("Tea")] };
  const table = { type: "table", content: [{ type: "tableRow", content: [cell] }] };
  const content = [p("First"), table, p("Second")];
  backend.descriptions["2"] = { type: "doc", version: 1, content };
  const user = await openIssue();
  await user.keyboard("{Shift>}e{/Shift}");
  const tea = await within(field("Description")).findByRole("cell");
  const drop = hold(tea, [picture()]);
  expect(cover()).toBeNull();
  expect(tea.closest(".kept")?.previousElementSibling?.className).toContain("drop-line");
  drop();
  await waitFor(() => expect(JSON.stringify(backend.drafts)).toContain("media new 0"));
  expect(tea.closest(".kept")?.previousElementSibling?.className).toContain("kept");
  expect(backend.attached).toHaveLength(1);
});
