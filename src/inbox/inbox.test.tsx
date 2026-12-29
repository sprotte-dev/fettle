// @vitest-environment jsdom
import { act, screen, waitFor, within } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import { beforeEach, expect, test, vi } from "vitest";
import type { InboxItem, NewsEvent } from "../backend";
import { backend, finishSync, ISSUES, plain, renderApp, SAM, selected, useBackend } from "../testing";

useBackend();

let hasFocus = true;
beforeEach(() => {
  hasFocus = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => hasFocus);
  backend.inbox = [
    item(2, comment("5", "Which kettle?", true)),
    item(3, comment("6", "It leaks", false)),
    item(4, priority("7")),
    item(1, { ...priority("8"), isRead: true }),
  ];
});

const item = (id: number, ...events: NewsEvent[]): InboxItem => ({
  issue: ISSUES.find((issue) => issue.id === String(id))!,
  events,
});

const comment = (id: string, text: string, mentionsUser: boolean): NewsEvent => ({
  id: `comment:${id}`,
  created: "2026-12-01T10:00:00Z",
  author: SAM,
  isForUser: true,
  isRead: false,
  kind: "comment",
  commentId: id,
  text,
  mentionsUser,
});

const priority = (id: string): NewsEvent => ({
  id: `change:${id}`,
  created: "2026-12-01T10:00:00Z",
  author: SAM,
  isForUser: false,
  isRead: false,
  kind: "changed",
  field: "priority",
  from: "Low",
  to: "High",
});

async function openInbox() {
  const user = await renderApp();
  await user.keyboard("i");
  await screen.findByRole("listbox", { name: "Inbox" });
  return user;
}

const section = (name: string) =>
  within(screen.getByRole("group", { name }))
    .getAllByRole("option")
    .map((row) => row.getAttribute("data-issue"));
const unread = () => screen.queryByLabelText(/^\d+ unread$/)?.textContent;

test("shows one row per issue, first what is meant for the user", async () => {
  await openInbox();
  expect(section("For you")).toEqual(["2", "3"]);
  expect(section("Also changed")).toEqual(["4"]);
  expect(section("Earlier")).toEqual(["1"]);
  expect(selected()).toContain("Sam Potter mentioned you: “Which kettle?”");
  expect(unread()).toBe("3");
});

test("ignores issue shortcuts while a local read error hides the inbox", async () => {
  const user = await openInbox();
  backend.onReadInbox = () => Promise.reject("Cannot read inbox");
  await finishSync({ changed: { lists: [{ kind: "inbox" }] } });
  await screen.findByText("Your inbox could not be read");
  await user.keyboard("r{Shift>}r{/Shift}p");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(backend.requests).toEqual([]);
});

test("search withdraws Mark all as read when a refresh hides the inbox", async () => {
  const user = await openInbox();
  await user.keyboard("{Meta>}k{/Meta}mark all");
  const search = within(screen.getByRole("dialog", { name: "Search" }));
  search.getByText("Mark all as read");
  backend.onReadInbox = () => Promise.reject("Cannot read inbox");
  await finishSync({ changed: { lists: [{ kind: "inbox" }] } });
  await screen.findByText("Your inbox could not be read");

  expect(search.queryByText("Mark all as read")).toBeNull();
  await user.keyboard("{Enter}");
  expect(backend.requests).toEqual([]);

  backend.onReadInbox = () => undefined;
  backend.inbox = [item(3, priority("9"))];
  await finishSync({ changed: { lists: [{ kind: "inbox" }] } });
  await user.click(await search.findByText("Mark all as read"));
  expect(backend.requests).toEqual([["mark_events", ["change:9"], true]]);
});

test("an issue that stays open is read, but keeps its place", async () => {
  backend.comments["2"] = [
    { id: "4", author: SAM, created: "2026-11-01T10:00:00Z", body: plain("Old"), isWaiting: false, isInternal: false },
    { id: "5", author: SAM, created: "2026-12-01T10:00:00Z", body: plain("Which kettle?"), isWaiting: false, isInternal: false },
  ];
  const user = await openInbox();
  await user.keyboard("{Enter}");
  const news = await screen.findByRole("region", { name: "New" });
  expect(news.textContent).toContain("Sam Potter mentioned you");
  await waitFor(() => expect(unread()).toBe("2"));
  expect(backend.requests).toEqual([["mark_events", ["comment:5"], true]]);

  expect(section("For you")).toEqual(["2", "3"]);
  // What was new stays visible for as long as the issue is open.
  expect(screen.getByRole("region", { name: "New" })).toBeTruthy();
  const comments = within(await screen.findByRole("region", { name: "Comments" })).getAllByRole("article");
  expect(comments.map((comment) => comment.textContent!.includes("New"))).toEqual([false, true]);

  await user.keyboard("{Escape}{Enter}");
  await screen.findByRole("article", { name: "DEMO-2" });
  expect(screen.queryByRole("region", { name: "New" })).toBeNull();
});

test("passing an issue on the way does not read it", async () => {
  const user = await openInbox();
  await user.keyboard("{Enter}jj");
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  expect(backend.requests).toEqual([["mark_events", ["change:7"], true]]);
});

test("nothing is read while the user is in another app", async () => {
  hasFocus = false;
  const user = await openInbox();
  await user.keyboard("{Enter}");
  await screen.findByRole("region", { name: "New" });
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(unread()).toBe("3");

  hasFocus = true;
  act(() => void window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(unread()).toBe("2"));
});

test("R brings a read issue back, also while it is open", async () => {
  const user = await openInbox();
  await user.keyboard("r");
  await waitFor(() => expect(unread()).toBe("2"));
  await user.keyboard("{Enter}");
  await screen.findByRole("article", { name: "DEMO-2" });
  await user.keyboard("r");
  await waitFor(() => expect(unread()).toBe("3"));
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(unread()).toBe("3");
});

test("all can be read at once", async () => {
  backend.onReadInbox = () => new Promise((resolve) => setTimeout(resolve, 20));
  const user = await openInbox();
  await user.click(screen.getByRole("button", { name: "Mark all as read" }));
  await waitFor(() => expect(section("Earlier")).toHaveLength(4));
  expect(screen.queryByRole("group", { name: "For you" })).toBeNull();
  expect(unread()).toBeUndefined();
});

test("news arrive with a sync", async () => {
  backend.inbox = [];
  const user = await renderApp();
  await user.keyboard("i");
  await screen.findByText("Loading issues");
  backend.inbox = [item(3, comment("9", "Hello", false))];
  await finishSync({ changed: { lists: [{ kind: "inbox" }] } });
  expect(selected()).toContain("Sam Potter commented: “Hello”");
  expect(unread()).toBe("1");
});

test("a notification from another site cannot open an issue with the same ID", async () => {
  backend.click = { account: "me other.atlassian.net", issueId: "3" };
  await renderApp();
  await waitFor(() => expect(backend.click).toBeNull());
  expect(screen.queryByRole("article")).toBeNull();
});

test("a click on a notification opens the issue, or the inbox when it was about several", async () => {
  backend.click = { account: backend.session.account!, issueId: "3" };
  await renderApp();
  await screen.findByRole("article", { name: "DEMO-3" });

  backend.click = { account: backend.session.account!, issueId: null };
  await act(() => emit("notification"));
  await screen.findByRole("listbox", { name: "Inbox" });
});
