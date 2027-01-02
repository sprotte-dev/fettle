// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Comment, InboxItem, NewsEvent } from "../backend";
import {
  backend,
  finishSync,
  ISSUES,
  plain,
  renderApp,
  SAM,
  selected,
  useBackend,
} from "../testing";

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
    {
      id: "4",
      author: SAM,
      created: "2026-11-01T10:00:00Z",
      updated: null,
      body: plain("Old"),
      parentId: null,
      isWaiting: false,
      isInternal: false,
    },
    {
      id: "5",
      author: SAM,
      created: "2026-12-01T10:00:00Z",
      updated: null,
      body: plain("Which kettle?"),
      parentId: null,
      isWaiting: false,
      isInternal: false,
    },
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
  const comments = within(await screen.findByRole("region", { name: "Activity" })).getAllByRole(
    "article",
  );
  expect(comments.map((comment) => comment.textContent.includes("New"))).toEqual([false, true]);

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

test("shows only unread issues when asked to, also after a restart", async () => {
  const user = await openInbox();
  await user.keyboard("r");
  await waitFor(() => expect(unread()).toBe("2"));
  await user.click(screen.getByRole("button", { name: "Unread" }));
  expect(section("For you")).toEqual(["3"]);
  expect(section("Also changed")).toEqual(["4"]);
  expect(screen.queryByRole("group", { name: "Earlier" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Inbox" }));

  // One that is read now keeps its place here as well.
  await user.keyboard("r");
  await waitFor(() => expect(unread()).toBe("1"));
  expect(section("For you")).toEqual(["3"]);

  cleanup();
  await openInbox();
  expect(section("Also changed")).toEqual(["4"]);
  expect(screen.queryByRole("group", { name: "For you" })).toBeNull();

  await user.keyboard("{Shift>}r{/Shift}");
  await screen.findByText("Nothing unread");
  await user.keyboard("{Shift>}u{/Shift}");
  expect(section("Earlier")).toHaveLength(4);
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

const written = (id: string, text: string): Comment => ({
  id,
  author: SAM,
  created: "2026-12-01T10:00:00Z",
  updated: null,
  body: plain(text),
  parentId: null,
  isWaiting: false,
  isInternal: false,
});

describe("the comment that a row is about", () => {
  /** Where the page of the issue has it. jsdom has no layout. */
  let top: number;
  let resize: () => void;
  beforeEach(() => {
    top = 900;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly changes: MutationObserver;
        constructor(private readonly report: (entries: unknown[]) => void) {
          this.changes = new MutationObserver(() => report([]));
          resize = () => this.isActive && report([]);
        }
        private isActive = true;
        observe(element: Element) {
          this.report([]);
          this.changes.observe(element, { childList: true, subtree: true });
        }
        unobserve() {}
        disconnect() {
          this.isActive = false;
          this.changes.disconnect();
        }
      },
    );
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(500);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (!this.matches("[data-comment]")) return new DOMRect(0, 0, 100, 40);
      return new DOMRect(0, top - this.closest(".issue")!.scrollTop, 100, 100);
    });
    backend.comments["2"] = [written("4", "Old"), written("5", "Which kettle?")];
    backend.comments["3"] = [written("6", "It leaks")];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** In the middle of a page that is 500 pixels high. */
  const middle = () => top - 200;
  const page = (id: number) => screen.findByRole("article", { name: `DEMO-${id}` });
  const wanted = () => document.querySelector("[data-wanted] .rich-text")?.textContent;
  const row = (id: number) => document.querySelector(`.page [data-issue="${id}"]`)!;

  test("is in the middle of the page and stands out for a moment", async () => {
    const user = await openInbox();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(wanted()).toBe("Which kettle?"));
    const issue = await page(2);
    expect(issue.scrollTop).toBe(middle());
    expect(document.activeElement).toBe(issue);

    // React expects this name in jsdom.
    fireEvent(
      document.querySelector("[data-wanted]")!,
      new Event("webkitAnimationEnd", { bubbles: true }),
    );
    expect(wanted()).toBeUndefined();
    await waitFor(() => expect(unread()).toBe("2"));
    expect(issue.scrollTop).toBe(middle());
  });

  test("changes with every row, and other news start at the top", async () => {
    const user = await openInbox();
    await user.click(row(2));
    await waitFor(() => expect(wanted()).toBe("Which kettle?"));
    await user.keyboard("j");
    await waitFor(() => expect(wanted()).toBe("It leaks"));
    expect((await page(3)).scrollTop).toBe(middle());
    await user.keyboard("j");
    await screen.findByText("Description 4");
    expect((await page(4)).scrollTop).toBe(0);
  });

  test("stays in place while something above it loads, until the user scrolls", async () => {
    const user = await openInbox();
    await user.click(row(2));
    await waitFor(() => expect(wanted()).toBeTruthy());
    const issue = await page(2);
    top = 1300;
    resize();
    expect(issue.scrollTop).toBe(middle());

    issue.scrollTop = 40;
    fireEvent.scroll(issue);
    top = 1500;
    resize();
    // The first Enter only moves the focus to the open issue.
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(issue);
    expect(issue.scrollTop).toBe(40);

    await user.click(row(2));
    expect(issue.scrollTop).toBe(middle());
  });

  test("is still found when adding older comments has moved the page", async () => {
    const user = await openInbox();
    await user.click(row(2));
    await waitFor(() => expect(wanted()).toBeTruthy());
    const issue = await page(2);
    vi.spyOn(issue, "scrollHeight", "get").mockReturnValue(5000);
    issue.scrollTop += 300;
    fireEvent.scroll(issue);
    top += 300;
    resize();
    expect(issue.scrollTop).toBe(middle());
  });

  test("does not interrupt what the user starts to write before it is there", async () => {
    let finish = () => {};
    const loading = new Promise<void>((resolve) => (finish = resolve));
    backend.notLoaded.add("2");
    backend.comments["2"] = [];
    backend.onLoad = () => loading;
    const user = await openInbox();
    await user.keyboard("{Enter}");
    const issue = await page(2);
    await user.click(within(issue).getByRole("heading", { name: "Kettle does not whistle" }));
    backend.comments["2"] = [written("5", "Which kettle?")];
    finish();
    await waitFor(() => expect(wanted()).toBe("Which kettle?"));
    expect(issue.scrollTop).toBe(0);
  });

  test("is loaded when it is older than those that come with the issue", async () => {
    backend.comments["2"] = [written("9", "Newer")];
    backend.olderComments["2"] = [written("5", "Which kettle?")];
    const user = await openInbox();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(wanted()).toBe("Which kettle?"));
    expect((await page(2)).scrollTop).toBe(middle());
  });

  test("leaves the user at the top and says why when it is not there", async () => {
    backend.comments["2"] = [];
    backend.olderComments["3"] = new Error("Could not reach Jira.");
    backend.comments["3"] = [];
    const user = await openInbox();
    await user.click(row(2));
    await screen.findByText("The comment is no longer in Jira");
    expect((await page(2)).scrollTop).toBe(0);
    await user.click(row(3));
    await screen.findByText("The comment could not be loaded: Could not reach Jira.");
  });

  test("is in the preview, also before its issue is loaded", async () => {
    backend.comments["2"] = [];
    const user = await openInbox();
    await user.keyboard(" ");
    const preview = await screen.findByRole("complementary", { name: "Preview of DEMO-2" });
    await within(preview).findByText("Description 2");
    within(preview).getByText("Which kettle?");

    await user.keyboard("j");
    within(await screen.findByRole("complementary", { name: "Preview of DEMO-3" })).getByText(
      "It leaks",
    );
  });

  test("opens from a notification, also when the issue is open already", async () => {
    const user = await openInbox();
    await user.click(row(2));
    const issue = await page(2);
    issue.scrollTop = 40;
    fireEvent.scroll(issue);
    backend.click = { account: backend.session.account!, issueId: "2", commentId: "4" };
    await act(() => emit("notification"));
    await waitFor(() => expect(wanted()).toBe("Old"));
    expect(issue.scrollTop).toBe(middle());
  });

  test("is not where a search opens the issue", async () => {
    const user = await openInbox();
    await user.keyboard("{Meta>}k{/Meta}DEMO-2");
    await within(screen.getByRole("dialog", { name: "Search" })).findByText(
      "Kettle does not whistle",
    );
    await user.keyboard("{Enter}");
    await screen.findByText("Description 2");
    expect((await page(2)).scrollTop).toBe(0);
    expect(wanted()).toBeUndefined();
  });
});
