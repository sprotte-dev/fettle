// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { Edit, Person } from "../backend";
import type { AdfNode } from "../shared/RichText";
import {
  backend,
  finishSync,
  ISSUES,
  openIssue,
  plain,
  renderApp,
  SAM,
  useBackend,
} from "../testing";

useBackend();

const comment = () => screen.getByRole("textbox", { name: "Add a comment" });

/** Opens DEMO-2 with the cursor in the comment. */
async function write() {
  const user = await openIssue();
  await user.keyboard("c");
  return user;
}

const send = (user: UserEvent) => user.keyboard("{Meta>}{Enter}{/Meta}");

const doc = (...content: AdfNode[]): AdfNode => ({ type: "doc", version: 1, content });
const p = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
const text = (text: string, mark?: string): AdfNode => ({
  type: "text",
  text,
  ...(mark !== undefined && { marks: [{ type: mark }] }),
});
const mention = ({ id, name }: Person) => ({ type: "mention", attrs: { id, text: `@${name}` } });

const isCustomerProject = () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, hasCustomers: true }));
};

/** What WebKit does when macOS replaces a word. */
function correct(word: Node, data: string) {
  const range = document.createRange();
  range.selectNodeContents(word);
  const correction = new InputEvent("beforeinput", {
    inputType: "insertReplacementText",
    data,
    bubbles: true,
    cancelable: true,
  });
  correction.getTargetRanges = () => [range];
  fireEvent(comment(), correction);
}

test("a word that macOS corrects keeps its formatting and its link", async () => {
  const user = await write();
  await user.keyboard("{Meta>}b{/Meta}tea{Meta>}b{/Meta} https://a.example ");
  correct(comment().querySelector("strong")!.firstChild!, "Tea");
  correct(comment().querySelector("a")!.firstChild!, "here");
  await send(user);

  const link = { type: "link", attrs: { href: "https://a.example/" } };
  await waitFor(() =>
    expect(backend.requests).toMatchObject([
      [
        "2",
        {
          value: {
            body: doc(
              p(text("Tea", "strong"), text(" "), { ...text("here"), marks: [link] }, text(" ")),
            ),
          },
        },
      ],
    ]),
  );
});

test("makes text bold with Cmd+B instead of hiding the sidebar", async () => {
  const user = await write();
  await user.keyboard("a {Meta>}b{/Meta}b");
  screen.getByRole("navigation", { name: "Lists" });
  expect(screen.getByRole("button", { name: "Bold" }).getAttribute("aria-pressed")).toBe("true");
  await send(user);

  await screen.findByText("Not sent yet");
  expect(backend.requests).toEqual([
    ["2", { field: "comment", value: { body: doc(p(text("a "), text("b", "strong"))) } }],
  ]);

  await user.keyboard("{Escape}{Meta>}b{/Meta}");
  expect(screen.queryByRole("navigation", { name: "Lists" })).toBeNull();
});

test("formats with the toolbar, and the text keeps the focus", async () => {
  const user = await write();
  await user.click(screen.getByRole("button", { name: "Bullet list" }));
  await user.keyboard("a");
  await send(user);

  await waitFor(() => expect(backend.requests).toHaveLength(1));
  const list = { type: "bulletList", content: [{ type: "listItem", content: [p(text("a"))] }] };
  expect(backend.requests).toEqual([["2", { field: "comment", value: { body: doc(list) } }]]);
});

test("opens the search with Cmd+K, but edits the link when there is one", async () => {
  const user = await write();
  await user.keyboard("See https://a.example/ {Meta>}k{/Meta}");
  await screen.findByRole("dialog", { name: "Search" });
  await user.keyboard("{Meta>}k{/Meta}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(screen.getByRole("button", { name: "Link" }));
  await screen.findByRole("dialog", { name: "Link" });
  await user.keyboard("nowhere at all{Enter}");
  await screen.findByText("This is not a web address.");
  await user.clear(screen.getByRole("textbox", { name: "Address of the link" }));
  await user.keyboard("b.example{Enter}");

  expect(screen.queryByRole("dialog")).toBeNull();
  const links = [...comment().querySelectorAll("a")].map(({ href }) => href);
  expect(links).toEqual(["https://a.example/", "https://b.example/"]);
});

test("Cmd+click on a link to an issue opens a tab and leaves the text on the screen", async () => {
  const user = await write();
  await user.keyboard("See https://example.atlassian.net/browse/DEMO-3 ");
  await user.keyboard("{Meta>}");
  await user.click(comment().querySelector("a")!);
  await user.keyboard("{/Meta}");

  await screen.findByRole("tab", { name: /DEMO-3/ });
  expect(comment().textContent).toContain("See https://");
  expect(backend.opened).toEqual([]);
});

test("gets the cursor back after a dialog that took it away", async () => {
  await write();
  comment().blur();
  // What browsers do when they remove a dialog after it has given the focus back.
  comment().focus();
  getSelection()!.collapse(document.body, 0);
  await waitFor(() => expect(comment().contains(getSelection()!.anchorNode)).toBe(true));
});

test("mentions people with the keyboard", async () => {
  const user = await write();
  await user.keyboard("Ask @");
  expect((await screen.findAllByRole("option", { name: /Demo|Sam/ })).length).toBe(2);
  await user.keyboard("po{Enter}now");
  expect(screen.queryByRole("listbox", { name: "People" })).toBeNull();
  await send(user);

  await waitFor(() => expect(backend.requests).toHaveLength(1));
  const body = doc(p(text("Ask "), mention(SAM), text(" now")));
  expect(backend.requests).toEqual([["2", { field: "comment", value: { body } }]]);
});

test("takes no first name behind an @ that stands alone", async () => {
  const user = await write();
  await user.keyboard("Meet @ ");
  expect(screen.queryByRole("listbox", { name: "People" })).toBeNull();
});

test("takes the focus even when an unfinished text cannot be read", async () => {
  backend.draftError = "The disk is full";
  const user = await write();
  expect(document.activeElement).toBe(comment());
  await user.keyboard("s");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("leaves an address in the text alone when nobody has written anything", async () => {
  backend.descriptions["2"] = doc(p(text("See https://example.com")));
  const user = await openIssue();
  await user.keyboard("{Shift>}E{/Shift}");
  await screen.findByRole("textbox", { name: "Description" });
  await send(user);

  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
  expect(backend.requests).toEqual([]);
});

test("asks Jira for other people and drops late answers", async () => {
  const answers = new Map<string, (people: Person[]) => void>();
  backend.onFindPeople = (query) => new Promise((resolve) => answers.set(query, resolve));
  const user = await write();
  await user.keyboard("@l");
  await waitFor(() => expect([...answers.keys()]).toEqual(["l"]));
  await user.keyboard("i");
  await waitFor(() => expect([...answers.keys()]).toEqual(["l", "li"]));

  answers.get("li")!([{ id: "li", name: "Li Wei" }]);
  await screen.findByRole("option", { name: "Li Wei" });
  answers.get("l")!([{ id: "late", name: "Lilo Late" }]);
  await new Promise((resolve) => setTimeout(resolve));
  expect(screen.queryByRole("option", { name: "Lilo Late" })).toBeNull();

  await user.click(screen.getByRole("option", { name: "Li Wei" }));
  expect(comment().textContent).toBe("@Li Wei ");
});

test("closes only the list of people with Esc, also without a connection", async () => {
  backend.onFindPeople = () => Promise.reject("Could not reach Jira.");
  const user = await write();
  await user.keyboard("@sam");
  await screen.findByRole("option", { name: "Sam Potter" });
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox", { name: "People" })).toBeNull();
  expect(document.activeElement).toBe(comment());
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(screen.getByRole("article", { name: "DEMO-2" }));
});

test("leaves the keys to an input method that is composing", async () => {
  const user = await write();
  await user.keyboard("@sam");
  await screen.findByRole("option", { name: "Sam Potter" });
  fireEvent.keyDown(comment(), { key: "Enter", keyCode: 229 });
  fireEvent.keyDown(comment(), { key: "Escape", keyCode: 229 });
  expect(comment().textContent).toBe("@sam");
  expect(document.activeElement).toBe(comment());
});

test("keeps a comment in its original window when another process switches accounts", async () => {
  const user = await write();
  await user.keyboard("For the tea team");
  backend.session = { ...backend.session, account: "me other.atlassian.net" };
  await send(user);
  await screen.findByText(/Another Jira account/);
  expect(backend.requests).toEqual([]);
  expect(comment().textContent).toBe("For the tea team");
});

test("shows a comment only to the team unless the user chooses the customers", async () => {
  isCustomerProject();
  const user = await write();
  const customers = () =>
    screen.getByRole<HTMLInputElement>("radio", { name: "Customers can see this" });
  expect(customers().checked).toBe(false);
  await user.keyboard("Internal");
  await send(user);
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  await waitFor(() => expect(comment().textContent).toBe(""));

  await user.click(customers());
  await user.click(comment());
  await user.keyboard("Public");
  await send(user);
  await waitFor(() => expect(backend.requests).toHaveLength(2));
  expect(backend.requests).toEqual([
    ["2", { field: "comment", value: { body: plain("Internal"), audience: "team" } }],
    ["2", { field: "comment", value: { body: plain("Public"), audience: "customers" } }],
  ]);
  await waitFor(() => expect(screen.getAllByText("Not sent yet")).toHaveLength(2));
  const articles = document.querySelectorAll<HTMLElement>("[data-comment]");
  const ids = Array.from(articles, (article) => article.dataset.comment);
  expect(new Set(ids).size).toBe(2);
  // The next one starts with the team again.
  await waitFor(() => expect(customers().checked).toBe(false));
  await user.keyboard("{Escape}j");
  await screen.findByText("Description 4");
  expect(screen.queryByText("Not sent yet")).toBeNull();
});

test("remembers who can see an unfinished comment", async () => {
  isCustomerProject();
  let user = await write();
  await user.keyboard("Half a");
  await user.click(screen.getByRole("radio", { name: "Customers can see this" }));
  await waitFor(() => expect(backend.drafts["comment 2"]?.audience).toBe("customers"));
  cleanup();

  user = await write();
  await waitFor(() => expect(comment().textContent).toBe("Half a"));
  expect(screen.getByRole("radio", { name: "Customers can see this" })).toHaveProperty(
    "checked",
    true,
  );
  await user.click(screen.getByRole("radio", { name: "Only your team" }));
  await waitFor(() => expect(backend.drafts["comment 2"]?.audience).toBe("team"));
});

test("marks comments that only the team can read", async () => {
  const about = { parentId: null, author: SAM, created: "2026-12-01T10:00:00Z", isWaiting: false };
  backend.comments["2"] = [
    { ...about, id: "1", body: plain("Secret"), isInternal: true },
    { ...about, id: "2", body: plain("Hello"), isInternal: false },
  ];
  await write();
  expect(screen.getByText("Only your team").closest("article")!.textContent).toContain("Secret");
});

test("keeps formatting and mentions of an unfinished text after a restart", async () => {
  let user = await write();
  await user.keyboard("**b** @sam");
  await screen.findByRole("option", { name: "Sam Potter" });
  await user.keyboard("{Enter}");
  const document = doc(p(text("b", "strong"), text(" "), mention(SAM), text(" ")));
  await waitFor(() => expect(backend.drafts["comment 2"]?.document).toEqual(document));
  cleanup();

  user = await write();
  await waitFor(() => expect(comment().textContent).toBe("b @Sam Potter "));
  await send(user);
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  expect(backend.requests).toEqual([["2", { field: "comment", value: { body: document } }]]);
});

test("reads unfinished texts of older versions, which had no formatting", async () => {
  const before: Edit = { field: "description", value: plain("Before") };
  backend.drafts = {
    "comment 2": { text: "One\nTwo\n\nThree", before: null },
    "description 2": { text: "After", before },
  };
  const user = await write();
  await waitFor(() => expect(comment().querySelectorAll("p")).toHaveLength(2));
  await send(user);
  await waitFor(() => expect(backend.requests).toHaveLength(1));

  await user.keyboard("{Escape}{Shift>}e{/Shift}!");
  await send(user);
  await waitFor(() => expect(backend.requests).toHaveLength(2));
  const lines = p(text("One"), { type: "hardBreak" }, text("Two"));
  expect(backend.requests).toEqual([
    ["2", { field: "comment", value: { body: doc(lines, p(text("Three"))) } }],
    ["2", { field: "description", value: plain("After!") }],
  ]);
  expect(backend.before).toEqual([undefined, before]);
});

test("offers no second comment when Jira has or may have the first one", async () => {
  const edit: Edit = { field: "comment", value: { body: doc(p(text("b"))), audience: "team" } };
  const rejected = { id: 7, issueId: "2", issueKey: "DEMO-2", edit, before: null, reason: "No" };
  const kind = { isConflict: false, isIncomplete: false, hasArrived: true };
  backend.changes = { waiting: 0, rejected: [{ ...rejected, ...kind }] };
  await renderApp();

  await screen.findByText('DEMO-2: Check this comment in Jira: "b".');
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  screen.getByRole("button", { name: "Try again" });
});

test("makes a rejected text with formatting a draft again", async () => {
  isCustomerProject();
  const body = doc(p(text("b", "strong"), mention(SAM)));
  const edit: Edit = { field: "comment", value: { body, audience: "customers" } };
  backend.changes = {
    waiting: 0,
    rejected: [
      {
        id: 7,
        issueId: "2",
        issueKey: "DEMO-2",
        edit,
        before: null,
        reason: "No",
        isConflict: false,
        isIncomplete: false,
        hasArrived: false,
      },
    ],
  };
  const user = await renderApp();
  await screen.findByText('DEMO-2: Comment not added: "b@Sam Potter".');
  await user.click(screen.getByRole("button", { name: "Edit" }));

  await waitFor(() => expect(comment().textContent).toBe("b@Sam Potter"));
  expect(backend.drafts["comment 2"]).toEqual({
    text: "b@Sam Potter",
    document: body,
    audience: "customers",
    before: null,
  });
});

test("keeps the meaning when only the text around a mention changes", async () => {
  const content = [{ type: "heading", attrs: { level: 2 }, content: [mention(SAM)] }, p(text("a"))];
  backend.descriptions["2"] = doc(...content);
  const user = await write();
  await user.keyboard("{Escape}{Shift>}e{/Shift}b");
  await send(user);
  await waitFor(() => expect(backend.requests).toHaveLength(1));
  expect(backend.requests).toEqual([
    ["2", { field: "description", value: doc(content[0], p(text("ab"))) }],
  ]);
});

describe("a reply", () => {
  const about = { author: SAM, created: "2026-12-01T10:00:00Z", isWaiting: false };
  const first = { ...about, id: "5", parentId: null, body: plain("Which kettle?") };
  const answer = { ...about, id: "6", parentId: "5", body: plain("The blue one") };
  const field = () => screen.getByRole("textbox", { name: "Write a reply" });
  const noField = () => expect(screen.queryByRole("textbox", { name: "Write a reply" })).toBeNull();
  const thread = () => screen.getByText("Which kettle?").closest<HTMLElement>(".thread")!;

  beforeEach(() => {
    backend.comments["2"] = [
      { ...first, isInternal: false },
      { ...answer, isInternal: true },
    ];
  });

  test("goes into the thread of the comment that the user clicks", async () => {
    const user = await openIssue();
    await user.click(screen.getAllByRole("button", { name: "Reply to Sam Potter" })[1]);
    expect(document.activeElement).toBe(field());
    await user.keyboard("Thanks");
    await send(user);

    await within(thread()).findByText("Not sent yet");
    await waitFor(noField);
    expect(backend.requests).toEqual([
      ["2", { field: "comment", value: { body: plain("Thanks"), parentId: "5" } }],
    ]);
    expect(document.activeElement).toBe(screen.getByRole("article", { name: "DEMO-2" }));
  });

  test("starts with the keyboard and leaves nothing behind when it is empty", async () => {
    const user = await openIssue();
    await user.keyboard("{Shift>}c{/Shift}");
    const picker = await screen.findByRole("dialog", { name: "Reply to" });
    expect(
      within(picker)
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toEqual(["The blue oneSam Potter", "Which kettle?Sam Potter"]);
    await user.keyboard("which{Enter}");
    expect(document.activeElement).toBe(field());
    await user.keyboard("{Escape}");
    noField();
    expect(backend.drafts).toEqual({});
  });

  test("is only for the team unless the user chooses the customers of a public comment", async () => {
    isCustomerProject();
    backend.comments["2"].push({ ...first, id: "7", body: plain("Secret"), isInternal: true });
    const user = await openIssue();
    const [reply, , replyToSecret] = screen.getAllByRole("button", { name: "Reply to Sam Potter" });
    await user.click(replyToSecret);
    const inForm = within(field().closest("form")!);
    inForm.getByText("Only your team can read this.");
    expect(inForm.queryByRole("radio")).toBeNull();
    await user.keyboard("Ours");
    await send(user);
    await waitFor(noField);

    await user.click(reply);
    const customers = within(field().closest("form")!).getByRole<HTMLInputElement>("radio", {
      name: "Customers can see this",
    });
    expect(customers.checked).toBe(false);
    await user.click(customers);
    await user.keyboard("Yours");
    await send(user);
    await waitFor(() => expect(backend.requests).toHaveLength(2));
    expect(backend.requests).toMatchObject([
      ["2", { value: { body: plain("Ours"), audience: "team", parentId: "7" } }],
      ["2", { value: { body: plain("Yours"), audience: "customers", parentId: "5" } }],
    ]);
  });

  test("survives a restart apart from the other texts, also without its comment", async () => {
    isCustomerProject();
    const written = (text: string) => ({ text, document: plain(text), before: null });
    backend.drafts = {
      "comment 2": written("New"),
      "reply:5 2": written("Half a"),
      "reply:4 2": { ...written("Lost"), audience: "customers" },
    };
    const user = await openIssue();
    await waitFor(() => expect(within(thread()).getByRole("textbox").textContent).toBe("Half a"));
    expect(comment().textContent).toBe("New");
    const lost = screen.getByText("Reply to an earlier comment").closest<HTMLElement>(".thread")!;
    expect(within(lost).getByRole("textbox").textContent).toBe("Lost");
    // Nobody knows whether customers can read what it replies to.
    within(lost).getByText("Only your team can read this.");

    await user.click(within(lost).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(Object.keys(backend.drafts)).toEqual(["comment 2", "reply:5 2"]));
    expect(screen.queryByText("Reply to an earlier comment")).toBeNull();
  });

  test("keeps its text field when its comment arrives or the user deletes the text", async () => {
    backend.drafts = { "reply:5 2": { text: "Half", document: plain("Half"), before: null } };
    const shown = backend.comments["2"];
    backend.comments["2"] = [];
    const user = await openIssue();
    await screen.findByText("Reply to an earlier comment");
    const before = await waitFor(field);
    await user.click(before);
    backend.comments["2"] = shown;
    await finishSync({ changed: { issues: ["2"] } });
    await waitFor(() => expect(thread().contains(before)).toBe(true));
    expect(document.activeElement).toBe(before);

    await user.keyboard("{Meta>}a{/Meta}{Backspace}");
    await waitFor(() => expect(backend.drafts).toEqual({}));
    expect(document.activeElement).toBe(before);
  });

  test("becomes a draft again when Jira refuses it", async () => {
    const value = { body: plain("Thanks"), parentId: "5" };
    const change = { id: 7, issueId: "2", issueKey: "DEMO-2", before: null, reason: "No" };
    const kind = { isConflict: false, isIncomplete: false, hasArrived: false };
    const edit: Edit = { field: "comment", value };
    backend.changes = { waiting: 0, rejected: [{ ...change, ...kind, edit }] };
    const user = await renderApp();
    await screen.findByText('DEMO-2: Reply not added: "Thanks".');
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(field().textContent).toBe("Thanks"));
    expect(thread().contains(field())).toBe(true);
  });
});
