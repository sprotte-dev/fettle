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
  ME,
  openIssue,
  plain,
  renderApp,
  SAM,
  useBackend,
} from "../testing";

const CREATED = "2026-12-01T10:00:00Z";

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
  await screen.findByText(/belongs to another Jira account/);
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
  const about = {
    parentId: null,
    author: SAM,
    created: CREATED,
    updated: CREATED,
    isWaiting: false,
  };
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
  const about = { author: SAM, created: CREATED, updated: CREATED, isWaiting: false };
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

describe("an own comment", () => {
  const about = { parentId: null, created: CREATED, isWaiting: false, isInternal: false };
  const own = { ...about, id: "8", author: ME, updated: CREATED, body: plain("Teh kettle") };
  const others = { ...about, id: "9", author: SAM, updated: CREATED, body: plain("Which one?") };
  const field = () => screen.getByRole("textbox", { name: "Edit comment" });
  const noField = () => expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
  const button = (name: string | RegExp) => screen.getByRole("button", { name });
  const edited = (body: AdfNode | null): Edit => ({
    field: "commentText",
    value: { id: "8", body, isInternal: false },
  });
  const draftOf = (text: string) => ({ text, document: plain(text) });
  const selectAll = "{Meta>}a{/Meta}";

  beforeEach(() => {
    backend.comments["2"] = [own, others];
  });

  test("changes in the same editor and says so", async () => {
    const user = await openIssue();
    expect(screen.queryByText("Edited")).toBeNull();
    // There is one for each of the own comments, and none for those of others.
    await user.click(button("Edit comment"));
    expect(document.activeElement).toBe(field());
    await user.keyboard(`${selectAll}The kettle`);
    await user.click(button(/^Save/));

    await waitFor(noField);
    expect(backend.requests).toEqual([["2", edited(plain("The kettle"))]]);
    expect(backend.before).toEqual([edited(plain("Teh kettle"))]);
    const article = screen.getByText("The kettle").closest("article")!;
    within(article).getByText("Edited");
    expect(document.activeElement).toBe(screen.getByRole("article", { name: "DEMO-2" }));
  });

  test("cannot become empty, which would delete it", async () => {
    const user = await openIssue();
    await user.click(button("Edit comment"));
    await user.keyboard(`${selectAll}{Backspace}`);
    expect(button(/^Save/)).toHaveProperty("disabled", true);
    await send(user);
    expect(backend.requests).toEqual([]);
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(backend.drafts).toEqual({}));
    screen.getByText("Teh kettle");
  });

  test("goes away after a question, together with its unfinished change", async () => {
    backend.drafts = { "edit:8 2": { ...draftOf("Half"), before: edited(own.body) } };
    const user = await openIssue();
    await screen.findByText("Half");
    await user.click(button("Delete comment"));
    const dialog = screen.getByRole("dialog", { name: "Delete your comment?" });
    expect(backend.requests).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(screen.queryByText("Teh kettle")).toBeNull());
    expect(backend.requests).toEqual([["2", edited(null)]]);
    expect(backend.before).toEqual([edited(own.body)]);
    await waitFor(() => expect(backend.drafts).toEqual({}));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("article", { name: "DEMO-2" }));
  });

  test("is there for the keyboard", async () => {
    const user = await openIssue();
    await user.keyboard("{Shift>}m{/Shift}");
    const picker = await screen.findByRole("dialog", { name: "Edit comment" });
    expect(within(picker).getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(field());
    // The open editor goes with its comment.
    await user.keyboard("{Meta>}k{/Meta}Delete a comment{Enter}");
    await screen.findByRole("dialog", { name: "Delete comment" });
    await user.keyboard("{Enter}");
    screen.getByRole("dialog", { name: "Delete your comment?" });
    await user.click(button("Delete"));
    await waitFor(() => expect(screen.queryByText("Teh kettle")).toBeNull());
    noField();
  });

  test("stays as it is where Jira does not allow more", async () => {
    backend.commentRights = { canEdit: false, canDelete: false };
    backend.comments["2"].push({ ...own, id: "waiting-1", isWaiting: true });
    await openIssue();
    expect(screen.queryByRole("button", { name: "Edit comment" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete comment" })).toBeNull();
    cleanup();

    backend.commentRights = { canEdit: true, canDelete: true };
    backend.comments["2"].splice(0, 1);
    await openIssue();
    expect(screen.queryByRole("button", { name: "Edit comment" })).toBeNull();
  });

  test("keeps every unfinished change on its own, also without the comment", async () => {
    backend.comments["2"].push({ ...own, id: "10", body: plain("Second") });
    backend.drafts = {
      "edit:8 2": { ...draftOf("First half"), before: edited(own.body) },
      "edit:7 2": {
        ...draftOf("Lost half"),
        before: {
          field: "commentText",
          value: { id: "7", body: plain("Lost"), isInternal: false },
        },
      },
    };
    const user = await openIssue();
    const lost = (await screen.findByText("Your change to an earlier comment")).closest("article")!;
    within(lost).getByText("Lost half");
    within(lost).getByText("Lost");
    await user.click(screen.getAllByRole("button", { name: "Edit comment" })[1]);
    await user.keyboard(`${selectAll}Second half`);
    await waitFor(() => expect(Object.keys(backend.drafts)).toHaveLength(3));

    await user.click(within(lost).getByRole("button", { name: "Continue" }));
    const before = field();
    expect(before.textContent).toBe("Lost half");
    expect(lost.contains(before)).toBe(true);
    screen.getByText("First half");
    screen.getByText("Second half");

    // The user goes on writing in the same field when the comment arrives.
    backend.comments["2"].unshift({ ...own, id: "7", body: plain("Lost") });
    await finishSync({ changed: { issues: ["2"] } });
    await waitFor(() => expect(screen.getAllByText("Lost")).toHaveLength(1));
    expect(document.activeElement).toBe(before);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Your change to an earlier comment")).toBeNull());
    screen.getByText("Lost half");
  });

  test("shows a change to an older one until Jira's answer has it", async () => {
    const older = { ...own, id: "1", created: "2026-11-01T10:00:00Z", body: plain("Old") };
    backend.olderComments["2"] = [older];
    backend.waitingEdits["2"] = [{ id: "1", body: plain("New"), isInternal: false }];
    const user = await openIssue();
    await user.click(await screen.findByRole("button", { name: /^Show 1 older/ }));
    await screen.findByText("New");
    expect(screen.queryByText("Old")).toBeNull();

    // Jira refuses it.
    backend.waitingEdits["2"] = [];
    await finishSync({ changed: { issues: ["2"] } });
    await screen.findByText("Old");
  });

  describe("that someone else has", () => {
    const rejected = (edit: Edit, inJira: AdfNode | null) => {
      const change = { id: 7, issueId: "2", issueKey: "DEMO-2", before: edited(own.body) };
      const kind = { isConflict: true, isIncomplete: false, hasArrived: false, reason: "Someone" };
      const other = edited(inJira) as Extract<Edit, { field: "commentText" }>;
      backend.changes = { waiting: 0, rejected: [{ ...change, ...kind, edit, inJira: other }] };
    };

    test("changed asks and keeps the text", async () => {
      rejected(edited(plain("Mine")), plain("Theirs"));
      const user = await renderApp();
      await screen.findByText('DEMO-2: Comment not changed to "Mine".');
      button("Change anyway");
      await user.click(button("Edit"));
      await waitFor(() =>
        expect(backend.drafts["edit:8 2"]).toMatchObject({
          text: "Mine",
          before: edited(own.body),
        }),
      );
      await screen.findByText("Not saved:");
    });

    test("deleted offers the text for a new comment, which is for the team", async () => {
      isCustomerProject();
      const user = await write();
      await user.click(screen.getByRole("radio", { name: "Customers can see this" }));
      rejected(edited(plain("Mine")), null);
      await finishSync({});
      await screen.findByText('DEMO-2: Comment not changed to "Mine".');
      expect(screen.queryByRole("button", { name: "Change anyway" })).toBeNull();
      await user.click(button("Use as new comment"));
      await waitFor(() => expect(comment().textContent).toBe("Mine"));
      expect(backend.drafts["comment 2"]).toMatchObject({ before: null, audience: "team" });
      const team = screen.getByRole<HTMLInputElement>("radio", { name: "Only your team" });
      expect(team.checked).toBe(true);
    });

    test("changed is only deleted after a question", async () => {
      rejected(edited(null), plain("Theirs"));
      const user = await renderApp();
      await screen.findByText("DEMO-2: Comment not deleted.");
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      await user.click(button("Delete anyway"));
      await waitFor(() => expect(backend.requests).toEqual([["retry_change", 7]]));
    });
  });
});
