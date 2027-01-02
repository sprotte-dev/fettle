// @vitest-environment jsdom
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import * as commands from "../backend";
import type {
  Comment,
  Content,
  FilledField,
  HistoryEntry,
  HistoryItem,
  LinkedIssue,
  WebLink,
} from "../backend";
import { fullDate } from "../shared/dates";
import type { AdfNode } from "../shared/RichText";
import {
  attachment,
  backend,
  EMPTY_CONTENT,
  finishSync,
  issue,
  ISSUES,
  ME,
  pause,
  plain,
  renderApp,
  SAM,
  SESSION,
  STATUSES,
  transfer,
  useBackend,
} from "../testing";
import { Uploads } from "./uploads";

useBackend();

const linked = (id: number, summary: string, status = STATUSES[0]): LinkedIssue => ({
  id: String(id),
  key: `DEMO-${id}`,
  summary,
  status,
});

const blockedBy = (id: number, summary: string) => ({
  id: `link ${id}`,
  relation: "is blocked by",
  issue: linked(id, summary),
});

/** Opens DEMO-2 with this content. */
async function open(content: Partial<Content> = {}) {
  backend.contents["2"] = { ...EMPTY_CONTENT, ...content };
  const user = await renderApp();
  await user.keyboard("{Enter}");
  await screen.findByRole("region", { name: "Activity" });
  return user;
}

const image = (attrs: AdfNode["attrs"]): AdfNode => ({
  type: "doc",
  content: [{ type: "mediaSingle", content: [{ type: "media", attrs }] }],
});

const KETTLE = { id: "uuid", type: "file", alt: "kettle.png", width: 800, height: 400 };

const sourceOf = (element: Element) =>
  new URL(element.querySelector("img")!.src).searchParams.toString();

/** The row of a linked issue, which the list can show as well. */
const linkedRow = (id: number) =>
  screen.getByRole("button", { name: new RegExp(`^(To Do|Done) DEMO-${id} `) });

const files = () => within(screen.getByRole("region", { name: "Attachments" }));

const newFile = (name: string, content = "tea") => new File([content], name);

const cancel = () =>
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));

test("shows an image at its place with its space reserved, and large after a click", async () => {
  backend.descriptions["2"] = image(KETTLE);
  const user = await open({ attachments: [{ ...attachment("7", "kettle.png"), mediaId: "uuid" }] });

  const picture = screen.getByRole("button", { name: "Show kettle.png" });
  expect(picture.style.aspectRatio).toBe("800 / 400");
  expect(picture.style.width).toBe("800px");
  expect(sourceOf(picture)).toBe(
    "account=me+example.atlassian.net&issue=2&media=uuid&name=kettle.png",
  );

  await user.click(picture);
  const viewer = within(screen.getByRole("dialog", { name: "kettle.png" }));
  await user.click(viewer.getByRole("button", { name: "Save in Downloads" }));
  await screen.findByText("Saved kettle.png in Downloads");

  cancel();
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(picture);
  await user.click(screen.getByRole("img", { name: "kettle.png" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  // The page behind it stayed where it was.
  screen.getByRole("article", { name: "DEMO-2" });
});

test("opens Jira for an image it cannot show and tries again when the files change", async () => {
  backend.descriptions["2"] = image(KETTLE);
  const user = await open();

  fireEvent.error(screen.getByRole("button", { name: "Show kettle.png" }).querySelector("img")!);
  const missing = screen.getByRole("button", { name: "kettle.png, open in Jira" });
  expect(missing.textContent).toContain("kettle.png");
  expect(missing.style.aspectRatio).toBe("800 / 400");
  expect(missing.querySelector("img")).toBeNull();
  await user.click(missing);
  expect(backend.opened).toEqual(["https://example.atlassian.net/browse/DEMO-2"]);

  backend.contents["2"] = { ...EMPTY_CONTENT, attachments: [attachment("7", "kettle.png")] };
  await finishSync({ changed: { issues: ["2"] } });
  await waitFor(() => expect(missing.querySelector("img")).toBeTruthy());
  fireEvent.load(missing.querySelector("img")!);
  screen.getByRole("button", { name: "Show kettle.png" });
});

test("never loads an image from another website", async () => {
  backend.descriptions["2"] = image({
    type: "external",
    url: "https://tracker.example/pixel.png",
    alt: "A pixel",
  });
  await open();

  await screen.findByRole("link", { name: "A pixel" });
  expect(document.querySelector("img:not(.avatar img)")).toBeNull();
});

test("shows a file in a text, but Jira when two files have its name", async () => {
  const menu = { id: "uuid", type: "file", alt: "menu.pdf" };
  backend.descriptions["2"] = {
    type: "doc",
    content: [{ type: "mediaGroup", content: [{ type: "media", attrs: menu }] }],
  };
  const user = await open({ attachments: [attachment("7", "menu.pdf")] });
  const inText = () => document.querySelector<HTMLElement>(".file-button")!;

  await user.click(inText());
  screen.getByRole("dialog", { name: "menu.pdf" });
  cancel();

  const attachments = [attachment("7", "menu.pdf"), attachment("8", "menu.pdf")];
  backend.contents["2"] = { ...EMPTY_CONTENT, attachments };
  await finishSync({ changed: { issues: ["2"] } });
  await waitFor(() => expect(files().getAllByRole("listitem")).toHaveLength(2));
  await user.click(inText());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(backend.opened).toHaveLength(1);
});

test("shows the file that a link in a comment leads to", async () => {
  const file = (id: string) => `https://example.atlassian.net/secure/attachment/${id}/prices.csv`;
  const link = (text: string, href: string) => ({
    type: "text",
    text,
    marks: [{ type: "link", attrs: { href } }],
  });
  const paragraph = [link("the prices", file("7")), link("of another issue", file("8"))];
  const body = { type: "doc", content: [{ type: "paragraph", content: paragraph }] };
  backend.comments["2"] = [{ ...comment(1, ""), body }];
  backend.previews["7"] = { kind: "text", text: "Tea;Price\nSencha;8,90\n" };
  const user = await open({ attachments: [attachment("7", "prices.csv")] });

  await user.click(screen.getByRole("link", { name: "the prices" }));
  const viewer = within(screen.getByRole("dialog", { name: "prices.csv" }));
  await viewer.findByRole("columnheader", { name: "Price" });
  viewer.getByRole("cell", { name: "8,90" });
  expect(backend.opened).toEqual([]);

  cancel();
  await user.click(screen.getByRole("link", { name: "of another issue" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(backend.opened).toEqual([file("8")]);
});

test("shows a long text in parts and a PDF file in a frame", async () => {
  backend.previews["7"] = { kind: "text", text: `${"a".repeat(100_000)}The end` };
  backend.previews["8"] = { kind: "pdf" };
  const user = await open({
    attachments: [attachment("7", "tea.log"), attachment("8", "menu.pdf")],
  });

  await user.click(files().getByRole("button", { name: /^tea\.log/ }));
  const more = await screen.findByRole("button", { name: "Show more" });
  expect(screen.queryByText(/The end$/)).toBeNull();
  await user.click(more);
  screen.getByText(/The end$/);
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

  cancel();
  await user.click(files().getByRole("button", { name: /^menu\.pdf/ }));
  const frame = await screen.findByTitle<HTMLIFrameElement>("menu.pdf");
  expect(new URL(frame.src).search).toBe("?account=me+example.atlassian.net&issue=2&attachment=8");
});

test("offers to save or open a file without a preview", async () => {
  const user = await open({ attachments: [attachment("7", "labels.zip")] });
  backend.previews["7"] = new Error("Could not reach Jira.");
  await user.click(files().getByRole("button", { name: /^labels/ }));
  const viewer = within(screen.getByRole("dialog", { name: "labels.zip" }));
  await viewer.findByText(/could not be loaded: Could not reach Jira\./);

  backend.previews["7"] = { kind: "unknown" };
  await user.click(viewer.getByRole("button", { name: "Try again" }));
  await viewer.findByText("Fettle has no preview for this kind of file.");
  await user.click(viewer.getByRole("button", { name: "Save in Downloads" }));
  await screen.findByText("Saved labels.zip in Downloads");
  await user.click(viewer.getByRole("button", { name: "Open in default app" }));
  expect(backend.requests).toEqual([
    ["save_attachment", "7"],
    ["open_attachment", "7"],
  ]);
});

test("lists the newest files first and opens them", async ({ onTestFinished }) => {
  vi.setSystemTime(new Date(2026, 11, 29));
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const names = ["1.png", "2.pdf", "3.txt", "4.txt", "5.txt", "6.txt", "7.txt"];
  const attachments = names.map((name, index) => ({
    ...attachment(String(index), name),
    created: new Date(2026, 10, index + 1, 11).toISOString(),
  }));
  const user = await open({ attachments });

  expect(files().getAllByRole("listitem")).toHaveLength(6);
  expect(files().getAllByRole("listitem")[0].textContent).toBe("7.txt 240 kB · Sam Potter · 7 Nov");
  await user.click(files().getByRole("button", { name: "Show all 7 attachments" }));
  expect(files().getAllByRole("listitem")).toHaveLength(7);

  const picture = files().getByRole("button", { name: /^1\.png/ });
  expect(sourceOf(picture)).toBe("account=me+example.atlassian.net&issue=2&attachment=0&small=");
  await user.click(picture);
  expect(sourceOf(screen.getByRole("dialog", { name: "1.png" }))).toBe(
    "account=me+example.atlassian.net&issue=2&attachment=0",
  );
  cancel();

  const { promise, resume } = pause();
  backend.onSend = () => promise;
  const pdf = files().getByRole("button", { name: /^2\.pdf/ });
  await user.pointer({ keys: "[MouseRight]", target: pdf });
  await user.click(screen.getByRole("menuitem", { name: "Open in default app" }));
  expect(pdf.getAttribute("aria-busy")).toBe("true");
  await resume();
  expect(backend.requests).toEqual([["open_attachment", "1"]]);
});

test("says that it does not open programs, and saves with the right-click menu", async () => {
  const user = await open({ attachments: [attachment("7", "descale.command")] });
  const row = files().getByRole("button", { name: /^descale/ });

  const showMenu = () => user.pointer({ keys: "[MouseRight]", target: row });
  await showMenu();
  await user.click(screen.getByRole("menuitem", { name: "Open in default app" }));
  await screen.findByText(/descale.command could be a program/);

  await showMenu();
  await user.click(screen.getByRole("menuitem", { name: "Save in Downloads" }));
  await screen.findByText("Saved descale.command in Downloads");
});

const rowOf = (name: string) => files().getByRole("button", { name: new RegExp(`^${name}`) });

async function askToDelete(user: Awaited<ReturnType<typeof open>>, row: HTMLElement) {
  await user.pointer({ keys: "[MouseRight]", target: row });
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  return screen.getByRole("dialog", { name: /^Delete ".+"\?$/ });
}

test("deletes a file after a question that names it", async () => {
  const user = await open({ attachments: [attachment("7", "secret.png")] });

  const question = await askToDelete(user, rowOf("secret.png"));
  within(question).getByRole("heading", { name: 'Delete "secret.png"?' });
  expect(question.textContent).not.toContain("used");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(backend.requests).toEqual([]);

  await askToDelete(user, rowOf("secret.png"));
  await user.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toEqual([["delete_attachment", "2", "7"]]);
  expect(screen.queryByText("Attachments")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("article", { name: "DEMO-2" }));
});

test("deletes exactly the file of the question, even if a sync changes the list", async () => {
  const [first, second] = [attachment("7", "steam.png"), attachment("8", "kettle.png")];
  const user = await open({ attachments: [first, second] });
  await askToDelete(user, rowOf("steam.png"));

  backend.contents["2"] = {
    ...EMPTY_CONTENT,
    attachments: [second, attachment("9", "steam.png")],
  };
  await finishSync({ changed: { issues: ["2"] } });
  await user.click(screen.getByRole("button", { name: "Delete" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toEqual([["delete_attachment", "2", "7"]]);
  expect(files().getAllByRole("listitem")).toHaveLength(2);
});

test.each([
  ["all", SAM.id, true],
  ["own", ME.id, true],
  ["own", SAM.id, false],
  ["own", null, false],
  ["none", ME.id, false],
  [null, ME.id, false],
] as const)(
  "with the permission for %s, a file of %s: %s",
  async (deletable, authorId, isShown) => {
    const file = { ...attachment("7", "secret.png"), authorId };
    const user = await open({ attachments: [file], deletable });

    await user.pointer({ keys: "[MouseRight]", target: rowOf("secret.png") });

    expect(screen.queryByRole("menuitem", { name: "Delete" }) !== null).toBe(isShown);
  },
);

test("deletes with the keyboard, and says why it has failed or what is left", async () => {
  backend.isCopyGone = false;
  backend.onSend = () => {
    throw "Could not reach Jira.";
  };
  const attachments = [
    { ...attachment("7", "mine.png"), authorId: ME.id },
    attachment("8", "other.png"),
  ];
  const user = await open({ attachments, deletable: "own" });

  await user.keyboard("{Meta>}k{/Meta}Delete an attachment{Enter}");
  const picker = await screen.findByRole("dialog", { name: "Delete attachment" });
  expect(within(picker).getAllByRole("option")).toHaveLength(1);
  await user.keyboard("{Enter}");
  screen.getByRole("dialog", { name: 'Delete "mine.png"?' });
  await user.keyboard("{Tab}{Enter}");
  await screen.findByText("Could not reach Jira.");
  rowOf("mine.png");

  backend.onSend = () => undefined;
  await user.click(screen.getByRole("button", { name: "Delete" }));
  await screen.findByText(/^Deleted mine.png in Jira. Its copy on this computer goes once/);
});

test("says where a file is used, as far as Fettle knows", async () => {
  const link = "https://example.atlassian.net/rest/api/3/attachment/content/7";
  const linkTo = (href: string): AdfNode => ({
    type: "doc",
    content: [{ type: "text", text: "this", marks: [{ type: "link", attrs: { href } }] }],
  });
  const withBody = (day: number, body: AdfNode) => ({ ...comment(day, ""), body });
  backend.descriptions["2"] = image(KETTLE);
  backend.comments["2"] = [withBody(2, linkTo(link)), withBody(3, linkTo(`${link}7`))];
  backend.olderComments["2"] = [withBody(1, image(KETTLE))];
  const attachments = [
    { ...attachment("7", "kettle.png"), mediaId: "uuid" },
    { ...attachment("8", "kettle.png"), mediaId: "other" },
  ];
  const user = await open({ attachments });
  const ask = async (index: number) => {
    const row = files().getAllByRole("button", { name: /^kettle.png/ })[index];
    const text = (await askToDelete(user, row)).textContent;
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    return text;
  };

  expect(await ask(0)).toContain(
    "It is used in the description and a comment, where it will be missing. Older comments are not loaded and may use it.",
  );
  const other = await ask(1);
  expect(other).not.toContain("used");
  expect(other).toContain("Older comments are not loaded and may use it.");

  await user.click(screen.getByRole("button", { name: "Show 1 older comment" }));
  await waitFor(async () => {
    const text = await ask(0);
    expect(text).toContain("the description and 2 comments");
    expect(text).not.toContain("Older");
  });
});

test("does not guess which file a text means", async () => {
  backend.descriptions["2"] = image({ ...KETTLE, alt: "steam.png" });
  const attachments = [attachment("7", "steam.png"), attachment("8", "steam.png")];
  const notes = { id: "customfield_1", name: "Notes", type: "longText" } as const;
  const content = image({ ...KETTLE, alt: "What it looks like" });
  const fields: FilledField[] = [{ ...notes, value: { kind: "longText", content } }];
  const user = await open({ attachments, fields });

  await askToDelete(user, files().getAllByRole("button", { name: /^steam/ })[0]);

  screen.getByText(/It may be used in the description and Notes\.$/);
});

test.each([
  ["uuid", "tea.txt"],
  ["uuid", "kettle.png"],
  [null, "tea.txt"],
])("a deleted image with the ID %s leaves the text, next to %s", async (mediaId, other) => {
  backend.descriptions["2"] = image(KETTLE);
  const file = { ...attachment("7", "kettle.png"), mediaId };
  const user = await open({ attachments: [file, attachment("8", other)] });
  fireEvent.load(screen.getByRole("button", { name: "Show kettle.png" }).querySelector("img")!);

  await askToDelete(user, files().getAllByRole("button", { name: /^kettle.png/ })[0]);
  await user.click(screen.getByRole("button", { name: "Delete" }));

  const missing = await screen.findByRole("button", { name: "kettle.png, open in Jira" });
  expect(missing.querySelector("img")).toBeNull();
});

test("a file that could not be recorded never blocks leaving the account", async () => {
  const uploads = new Uploads();
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("Disk full");
  });
  try {
    uploads.add(ISSUES[1], [newFile("menu.txt")]);
    const [file] = uploads.current();
    expect(file.error).toContain("Disk full");
    await uploads.flushAll();
    expect(backend.attached).toEqual([]);
    uploads.dismiss(file.id);
    expect(uploads.current()).toEqual([]);
  } finally {
    write.mockRestore();
  }
});

test("attaches the files that the user chooses, one after the other", async () => {
  const user = await open();
  const input = screen.getByLabelText<HTMLInputElement>("Files to attach");
  const asked = vi.spyOn(input, "click");
  await user.keyboard("{Shift>}A{/Shift}");
  expect(asked).toHaveBeenCalledOnce();

  const { promise, resume } = pause();
  backend.onSend = () => promise;
  await user.upload(input, [newFile("menu.txt", "Thé"), newFile("prices.txt")]);

  const progress = await screen.findByRole("progressbar", { name: "Attaching menu.txt" });
  await waitFor(() => expect(progress.textContent).toBe("50 %"));
  screen.getByRole("progressbar", { name: "Attaching prices.txt" });
  expect(backend.attached).toEqual([["2", "menu.txt", "Thé"]]);

  // They go on while the user looks at something else, and to the right issue.
  await user.keyboard("j");
  await screen.findByText("Description 4");
  expect(screen.queryByRole("progressbar")).toBeNull();
  await resume();
  await waitFor(() => expect(backend.attached).toHaveLength(2));
  expect(backend.attached[1]).toEqual(["2", "prices.txt", "tea"]);
  await user.keyboard("k");
  await waitFor(() => expect(files().getAllByRole("listitem")).toHaveLength(2));
  expect(screen.queryByRole("progressbar")).toBeNull();
});

test("tries a failed upload again only when the user wants it", async () => {
  const user = await open();
  backend.onSend = () => {
    throw "Could not reach Jira.";
  };
  await user.upload(screen.getByLabelText("Files to attach"), newFile("menu.txt"));

  await screen.findByText("Not attached: Could not reach Jira.");
  await finishSync({ changed: { issues: ["2"] } });
  expect(backend.attached).toHaveLength(1);

  backend.onSend = () => undefined;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await files().findByRole("button", { name: /^menu\.txt/ });
  expect(backend.attached).toHaveLength(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("keeps an unconfirmed upload and its warning across sync and restart without resending", async () => {
  let user = await open();
  const reason = "Jira took too long to respond. The file may have arrived anyway.";
  backend.uploadOutcome = { result: "unconfirmed", reason };
  await user.upload(screen.getByLabelText("Files to attach"), newFile("menu.txt"));

  await screen.findByText(`Upload unconfirmed: ${reason}`);
  await finishSync({ changed: { issues: ["2"] } });
  expect(backend.attached).toHaveLength(1);

  cleanup();
  user = await renderApp();
  const lost = within(await screen.findByRole("alert"));
  lost.getByText("DEMO-2: menu.txt upload unconfirmed.");
  lost.getByText(reason);
  await user.click(lost.getByRole("button", { name: "Open issue" }));
  await screen.findByText(`Upload unconfirmed: ${reason}`);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(backend.attached).toHaveLength(1);
});

test("a manual retry can give a definite refusal after an unconfirmed upload", async () => {
  const user = await open();
  backend.uploadOutcome = { result: "unconfirmed", reason: "Jira returned HTTP 500." };
  await user.upload(screen.getByLabelText("Files to attach"), newFile("menu.txt"));
  await screen.findByText("Upload unconfirmed: Jira returned HTTP 500.");

  backend.onSend = () => {
    throw "No permission.";
  };
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Not attached: No permission.");
  expect(backend.attached).toHaveLength(2);
});

test("forgets a failed upload", async () => {
  const user = await open();
  backend.onSend = () => {
    throw "The file is too big.";
  };
  await user.upload(screen.getByLabelText("Files to attach"), newFile("menu.txt"));

  await user.click(await screen.findByRole("button", { name: "Dismiss menu.txt" }));
  expect(screen.queryByRole("region", { name: "Attachments" })).toBeNull();
});

test("attaches files that are dropped on the page, but not on the list", async () => {
  await open();
  const page = screen.getByRole("article", { name: "DEMO-2" });
  const dataTransfer = transfer([newFile("menu.txt")]);

  fireEvent.dragOver(page, { dataTransfer });
  screen.getByText("Drop to attach to DEMO-2");
  fireEvent.dragLeave(page);
  await waitFor(() => expect(screen.queryByText("Drop to attach to DEMO-2")).toBeNull());

  fireEvent.dragOver(page, { dataTransfer });
  fireEvent.drop(page, { dataTransfer });
  expect(screen.queryByText("Drop to attach to DEMO-2")).toBeNull();
  await waitFor(() => expect(backend.attached).toEqual([["2", "menu.txt", "tea"]]));

  // The window would show the file instead of Fettle.
  const elsewhere = createEvent.drop(screen.getByRole("main"), { dataTransfer });
  fireEvent(screen.getByRole("main"), elsewhere);
  expect(elsewhere.defaultPrevented).toBe(true);
  expect(backend.attached).toHaveLength(1);
});

test("takes no folders", async () => {
  await open();
  const folder = {
    ...transfer([newFile("tea")]).items[0],
    webkitGetAsEntry: () => ({ isDirectory: true }),
  };

  fireEvent.drop(screen.getByRole("article", { name: "DEMO-2" }), {
    dataTransfer: { types: ["Files"], items: [folder] },
  });

  await screen.findByText("Jira takes no folders. Compress them first.");
  expect(backend.attached).toEqual([]);
});

test("attaches a pasted image, but leaves pasted text to the text field", async () => {
  await open();
  const field = screen.getByRole("textbox", { name: "Add a comment" });

  const clipboardData = transfer([newFile("image.png")], "42");
  fireEvent.paste(field, { clipboardData });
  expect(field.textContent).toBe("42");
  // Nobody wants a picture of the text on the issue either.
  const page = screen.getByRole("article", { name: "DEMO-2" });
  expect(fireEvent.paste(page, { clipboardData })).toBe(true);

  expect(fireEvent.paste(field, { clipboardData: transfer([newFile("image.png")]) })).toBe(false);
  await waitFor(() => expect(backend.attached).toHaveLength(1));
  expect(backend.attached[0][1]).toMatch(/^image-\d{8}-\d{6}-1\.png$/);

  // The Finder also copies the names.
  const copied = transfer([newFile("menu.txt")], "menu.txt");
  expect(fireEvent.paste(page, { clipboardData: copied })).toBe(false);
  await waitFor(() => expect(backend.attached[1]).toEqual(["2", "menu.txt", "tea"]));
});

test("attaches nothing that is dropped on a dialog", async () => {
  const user = await open({ attachments: [attachment("7", "kettle.png")] });
  await user.click(files().getByRole("button", { name: /^kettle/ }));
  const dataTransfer = transfer([newFile("menu.txt")]);

  fireEvent.dragOver(screen.getByRole("dialog"), { dataTransfer });
  expect(screen.queryByText("Drop to attach to DEMO-2")).toBeNull();
  fireEvent.drop(screen.getByRole("dialog"), { dataTransfer });
  expect(backend.attached).toEqual([]);
});

test("says when a file cannot be read and keeps no part of it", async () => {
  const user = await open();
  const file = newFile("menu.txt");
  file.slice = () => ({ arrayBuffer: () => Promise.reject(new Error("gone")) }) as unknown as Blob;
  await user.upload(screen.getByLabelText("Files to attach"), file);

  await screen.findByText(
    "Not attached: Fettle cannot read the file. It may have been moved or changed.",
  );
  expect(backend.requests).toEqual([["cancel_upload", 1]]);

  cleanup();
  await renderApp();
  await screen.findByText("DEMO-2: menu.txt not attached.");
});

test("names the files that were on their way when Fettle was closed", async () => {
  let user = await open();
  backend.onSend = () => new Promise(() => {});
  const input = () => screen.getByLabelText("Files to attach");
  await user.upload(input(), [newFile("menu.txt"), newFile("prices.txt")]);
  await waitFor(() => expect(backend.attached).toHaveLength(1));

  cleanup();
  user = await renderApp();
  const lost = within(await screen.findByRole("alert"));
  lost.getByText("DEMO-2: menu.txt upload unconfirmed.");
  lost.getByText(/Fettle was closed before Jira had confirmed this file/);
  lost.getByText("1 of 2");
  await user.click(lost.getByRole("button", { name: "Open issue" }));
  await screen.findByRole("region", { name: "Attachments" });
  expect(files().getAllByText(/^Upload unconfirmed: Fettle was closed/)).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

  await user.click(lost.getByRole("button", { name: "Dismiss" }));
  await screen.findByText("DEMO-2: prices.txt upload unconfirmed.");
  await user.click(screen.getByRole("button", { name: "Dismiss prices.txt" }));
  expect(screen.queryByRole("alert")).toBeNull();
  // Nothing was sent again.
  expect(backend.attached).toHaveLength(1);

  cleanup();
  await renderApp();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("groups linked issues, counts finished subtasks and opens them", async () => {
  const user = await open({
    links: [
      blockedBy(3, "Descale the kettle"),
      { id: "x", relation: "blocks", issue: linked(9, "Serve breakfast") },
      blockedBy(1, "Order more tea"),
    ],
    subtasks: [linked(4, "Label the tea tins", STATUSES[2]), linked(5, "Buy a label printer")],
  });

  within(screen.getByRole("region", { name: "Subtasks" })).getByText("1 of 2 done");
  const group = within(screen.getByRole("group", { name: "is blocked by" }));
  expect(group.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([
    " DEMO-3 Descale the kettle",
    " DEMO-1 Order more tea",
  ]);

  // Only Jira has this one.
  const { promise, resume } = pause();
  backend.jira = promise.then(() => [{ ...issue(9, "Serve breakfast", "toDo"), isMine: false }]);
  await user.click(linkedRow(9));
  screen.getByRole("article", { name: "DEMO-2" });
  await resume();
  await screen.findByRole("article", { name: "DEMO-9" });
});

test("goes back from a linked issue to the same place, unless the user is writing", async () => {
  const user = await open({ links: [blockedBy(3, "Descale the kettle")] });
  const page = screen.getByRole("article", { name: "DEMO-2" });
  page.scrollTo({ top: 300 });
  await user.click(linkedRow(3));
  await screen.findByText("Description 3");
  expect(page.scrollTop).toBe(0);

  await user.keyboard("c{Meta>}{ArrowLeft}{/Meta}");
  screen.getByRole("article", { name: "DEMO-3" });
  await user.keyboard("{Escape}{Meta>}{ArrowLeft}{/Meta}");
  expect(document.activeElement).toBe(screen.getByRole("article", { name: "DEMO-2" }));
  expect(page.scrollTop).toBe(300);

  await user.click(screen.getByRole("button", { name: "Go forward" }));
  screen.getByRole("article", { name: "DEMO-3" });
});

test("does not open a linked issue when the user has gone on", async () => {
  const user = await open({ links: [blockedBy(9, "Serve breakfast")] });
  const { promise, resume } = pause();
  backend.jira = promise.then(() => [issue(9, "Serve breakfast", "toDo")]);
  await user.click(linkedRow(9));

  await user.keyboard("j");
  await screen.findByText("Description 4");
  await resume();
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  screen.getByRole("article", { name: "DEMO-4" });
});

test.each(["jk", "{Escape}{Enter}"])(
  "returning to the same issue with %s forgets a pending link",
  async (keys) => {
    const user = await open({ links: [blockedBy(9, "Serve breakfast")] });
    const { promise, resume } = pause();
    backend.jira = promise.then(() => [issue(9, "Serve breakfast", "toDo")]);
    await user.click(linkedRow(9));
    await user.keyboard(keys);
    await screen.findByText("Description 2");
    await resume();
    screen.getByRole("article", { name: "DEMO-2" });
  },
);

const SITE = "https://example.atlassian.net";

const linkTo = (href: string): AdfNode => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "inlineCard", attrs: { url: href } }] }],
});

test("opens an issue that a text links to in Fettle, and leads back", async () => {
  backend.descriptions["2"] = linkTo(`${SITE}/browse/DEMO-9`);
  backend.jira = Promise.resolve([issue(9, "Serve breakfast", "toDo")]);
  const user = await open();

  await user.click(screen.getByRole("link"));
  await screen.findByRole("article", { name: "DEMO-9" });
  expect(backend.opened).toEqual([]);

  await user.keyboard("{Meta>}{ArrowLeft}{/Meta}");
  screen.getByRole("article", { name: "DEMO-2" });
  // The click was not meant for the text around the link.
  expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
});

test("starts at the comment that the link names", async () => {
  backend.descriptions["2"] = linkTo(`${SITE}/browse/DEMO-3?focusedCommentId=7`);
  backend.comments["3"] = [
    {
      id: "7",
      author: SAM,
      created: "2026-01-02T10:00:00Z",
      updated: null,
      body: plain("Use vinegar"),
      isInternal: false,
      parentId: null,
      isWaiting: false,
    },
  ];
  const user = await open();

  await user.click(screen.getByRole("link"));
  const comment = (await screen.findByText("Use vinegar")).closest("article")!;
  expect(comment.dataset.wanted).toBe("true");
});

test("opens a link to an issue in a new tab, or in Jira from its menu", async () => {
  const url = `${SITE}/browse/DEMO-3`;
  backend.descriptions["2"] = linkTo(url);
  const user = await open();

  await user.keyboard("{Meta>}");
  await user.click(screen.getByRole("link"));
  await user.keyboard("{/Meta}");
  await screen.findByRole("tab", { name: /DEMO-3/ });
  screen.getByRole("article", { name: "DEMO-2" });

  fireEvent.contextMenu(screen.getByRole("link"));
  await user.click(screen.getByRole("menuitem", { name: "Open in Jira" }));
  expect(backend.opened).toEqual([url]);
});

test("says why an issue that a text links to does not open", async () => {
  backend.descriptions["2"] = linkTo(`${SITE}/browse/DEMO-9`);
  const user = await open();
  await user.click(screen.getByRole("link"));
  await screen.findByText("DEMO-9 does not exist, or you are not allowed to see it.");
  screen.getByRole("article", { name: "DEMO-2" });
});

test("opens every other link in the browser", async () => {
  const url = "https://other.atlassian.net/browse/DEMO-3";
  backend.descriptions["2"] = linkTo(url);
  const user = await open();
  await user.click(screen.getByRole("link"));
  expect(backend.opened).toEqual([url]);
  screen.getByRole("article", { name: "DEMO-2" });
});

test("shows a new status of a linked issue", async () => {
  await open({ subtasks: [linked(3, "Descale the kettle")] });

  backend.contents["2"] = {
    ...EMPTY_CONTENT,
    subtasks: [linked(3, "Descale the kettle", STATUSES[2])],
  };
  await finishSync({ changed: { issues: ["3"] } });

  await screen.findByText("1 of 1 done");
});

test("links another issue in both directions", async () => {
  const user = await open({ links: [blockedBy(3, "Descale the kettle")] });

  await user.keyboard("{Shift>}L{/Shift}");
  await user.click(await screen.findByText("blocks"));
  await user.type(screen.getByRole("combobox", { name: "DEMO-2 blocks" }), "label");
  await user.click(await screen.findByRole("option", { name: "DEMO-4 Label the tea tins" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await user.click(screen.getByRole("button", { name: /^Link an issue/ }));
  await user.click(await screen.findByText("is blocked by", { selector: ".choice span" }));
  await user.type(screen.getByRole("combobox"), "the");
  const found = await screen.findByRole("option", { name: "DEMO-4 Label the tea tins" });
  // Neither the issue itself nor what is linked like this already.
  expect(screen.queryByRole("option", { name: /DEMO-[23] / })).toBeNull();
  await user.click(found);

  await waitFor(() =>
    expect(backend.requests).toEqual([
      ["add_link", "1", "2", "4"],
      ["add_link", "1", "4", "2"],
    ]),
  );
});

test("links only issues of this site", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => void vi.useRealTimers());
  const askJira = vi.spyOn(commands, "findInJira");
  const user = await open();
  await user.keyboard("{Shift>}L{/Shift}");
  await user.click(await screen.findByText("relates to"));
  const dialog = within(screen.getByRole("dialog"));
  const paste = async (text: string) => {
    await user.clear(dialog.getByRole("combobox"));
    await user.paste(text);
  };

  await paste("https://pot.atlassian.net/browse/DEMO-4");
  await dialog.findByText("This link leads to another Jira site, pot.atlassian.net.");
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(askJira).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  expect(dialog.queryByRole("option")).toBeNull();

  for (const site of ["example.atlassian.net.example.com", "example.atlassian.net"]) {
    await paste(`https://${site}/browse/DEMO-9`);
    await dialog.findByRole("option", { name: /DEMO-9/ });
    await waitFor(() =>
      expect(askJira).toHaveBeenLastCalledWith(SESSION.account, "DEMO-9", undefined),
    );
  }
  expect(backend.requests).toEqual([]);
});

test("links an issue that only Jira has by its key", async () => {
  backend.jira = [issue(9, "Serve breakfast", "toDo")];
  const user = await open();

  await user.keyboard("{Shift>}L{/Shift}");
  // A relation that is the same in both directions is there only once.
  await user.click(await screen.findByText("relates to"));
  await user.type(screen.getByRole("combobox"), "demo-9");
  await user.keyboard("{Enter}");

  await waitFor(() => expect(backend.requests).toEqual([["add_link", "2", "2", "9"]]));
});

test("closing the link picker cancels a lookup before it can add a link", async () => {
  const user = await open();
  const { promise, resume } = pause();
  backend.jira = promise.then(() => [issue(9, "Serve breakfast", "toDo")]);
  await user.keyboard("{Shift>}L{/Shift}");
  await user.click(await screen.findByText("relates to"));
  await user.type(screen.getByRole("combobox"), "demo-9");
  await screen.findByRole("option", { name: /DEMO-9/ });
  await user.keyboard("{Enter}");
  cancel();
  expect(screen.queryByRole("dialog")).toBeNull();
  await resume();
  expect(backend.issues).toContainEqual(expect.objectContaining({ id: "9" }));
  expect(backend.requests).toEqual([]);
});

test("removes a link after asking and gives the focus back to the page", async () => {
  const user = await open({ links: [blockedBy(3, "Descale the kettle")] });
  const remove = screen.getByRole("button", { name: "Remove link to DEMO-3" });

  await user.click(remove);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(backend.requests).toEqual([]);

  await user.click(remove);
  await user.click(screen.getByRole("button", { name: "Remove link" }));
  await waitFor(() => expect(screen.queryByText("Linked issues")).toBeNull());
  expect(backend.requests).toEqual([["remove_link", "2", "3", "link 3"]]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("article", { name: "DEMO-2" }));
});

const webLink = (id: string, title: string, host = "example.com"): WebLink => ({
  id,
  url: `https://${host}/${id}`,
  host,
  title,
  summary: null,
  relation: null,
  app: null,
});

const webLinks = () => within(screen.getByRole("region", { name: "Web links" }));

test("loads the web links with the page and opens one in the browser", async () => {
  const page = { ...webLink("7", "Page"), relation: "mentioned in", app: "Confluence" };
  backend.webLinks["2"] = [page, webLink("8", "github.com", "elsewhere.example.com")];
  const user = await open({ webLinks: null });
  await screen.findByText("mentioned in · Confluence");

  // The real website is there, whatever the title says.
  const other = webLinks().getByRole("button", { name: "github.com elsewhere.example.com" });
  await user.click(other);
  expect(backend.opened).toEqual(["https://elsewhere.example.com/8"]);
  await user.pointer({ keys: "[MouseRight]", target: other });
  await user.click(screen.getByRole("menuitem", { name: "Open in browser" }));
  expect(backend.opened).toHaveLength(2);

  // An app can add one at any time.
  backend.webLinks["2"] = [page];
  backend.issues = ISSUES.map((other) => ({ ...other, updated: "2026-12-02T10:00:00Z" }));
  await finishSync({ changed: { issues: ["2"] } });
  await waitFor(() => expect(webLinks().getAllByRole("button")).toHaveLength(1));
});

test("keeps saved web links without a connection and says when there are none yet", async () => {
  backend.webLinks["2"] = new Error("Could not reach Jira.");
  const user = await open({ webLinks: null });

  await screen.findByText(/not loaded yet: Could not reach Jira/);
  backend.webLinks["2"] = [webLink("7", "Design")];
  await user.click(webLinks().getByRole("button", { name: "Try again" }));
  await webLinks().findByRole("button", { name: "Design example.com" });

  const ask = vi.fn(() => new Error("Could not reach Jira."));
  Object.defineProperty(backend.webLinks, "2", { get: ask });
  await user.keyboard("{Escape}{Enter}");
  await waitFor(() => expect(ask).toHaveBeenCalled());
  webLinks().getByRole("button", { name: "Design example.com" });
  expect(webLinks().queryByText(/not loaded/)).toBeNull();
});

test("adds a web link with its address as the title, with the same mark when trying again", async () => {
  backend.onSend = () => {
    throw "Jira took too long to respond.";
  };
  const user = await open();

  await user.click(screen.getByRole("button", { name: "Add a web link" }));
  await user.type(screen.getByLabelText("Address"), "x-notes://tea{Enter}");
  await screen.findByText("This is not the address of a website.");
  await user.clear(screen.getByLabelText("Address"));
  await user.type(screen.getByLabelText("Address"), "example.com/tea{Enter}");
  await screen.findByText("Jira took too long to respond.");
  backend.onSend = () => undefined;
  await user.click(screen.getByRole("button", { name: "Add link" }));

  await webLinks().findByRole("button", { name: "https://example.com/tea example.com" });
  expect(screen.queryByRole("dialog")).toBeNull();
  const [first, second] = backend.requests as [string, string, { mark: string }][];
  expect(first[2]).toMatchObject({ url: "https://example.com/tea", mark: expect.any(String) });
  expect(second).toEqual(first);
});

test("never removes what a web link has become while asking", async () => {
  const link = webLink("8", "Design");
  const user = await open({ webLinks: [link] });
  await user.click(screen.getByRole("button", { name: /^Remove link to/ }));

  const changed = { ...link, url: `${link.url}/other` };
  backend.webLinks["2"] = [changed];
  backend.issues = ISSUES.map((other) => ({ ...other, updated: "2026-12-02T10:00:00Z" }));
  await finishSync({ changed: { issues: ["2"] } });
  await waitFor(() => expect(backend.contents["2"].webLinks).toEqual([changed]));
  await user.click(screen.getByRole("button", { name: "Remove link" }));
  expect(backend.requests).toEqual([["remove_web_link", "2", link]]);
});

test("removes a web link after asking, but offers no removal for those of apps", async () => {
  const page = { ...webLink("7", "Page"), relation: "mentioned in", app: "Confluence" };
  const user = await open({ webLinks: [page, webLink("8", "Design")] });

  const row = webLinks().getByRole("button", { name: /^Page/ });
  await user.pointer({ keys: "[MouseRight]", target: row });
  screen.getByRole("menuitem", { name: "Copy address" });
  expect(screen.queryByRole("menuitem", { name: "Remove link" })).toBeNull();
  cancel();

  await user.click(screen.getByRole("button", { name: /^Remove link to/ }));
  await user.click(screen.getByRole("button", { name: "Remove link" }));
  await waitFor(() => expect(webLinks().getAllByRole("button")).toEqual([row]));
  expect(backend.requests).toEqual([["remove_web_link", "2", webLink("8", "Design")]]);
  expect(document.activeElement).toBe(screen.getByRole("article", { name: "DEMO-2" }));
});

test("says why a link was not removed", async () => {
  backend.onSend = () => {
    throw "Could not reach Jira.";
  };
  const user = await open({ links: [blockedBy(3, "Descale the kettle")] });

  await user.pointer({ keys: "[MouseRight]", target: linkedRow(3) });
  await user.click(screen.getByRole("menuitem", { name: "Remove link" }));
  await user.click(screen.getByRole("button", { name: "Remove link" }));

  await screen.findByText("Could not reach Jira.");
  linkedRow(3);
});

test("closes the menu of a link that a sync has removed", async () => {
  const user = await open({ links: [blockedBy(3, "Descale the kettle")] });
  await user.pointer({ keys: "[MouseRight]", target: linkedRow(3) });
  screen.getByRole("menu");

  backend.contents["2"] = EMPTY_CONTENT;
  await finishSync({ changed: { issues: ["2"] } });

  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

const comment = (day: number, content: string, repliesTo?: number): Comment => ({
  id: String(day),
  parentId: repliesTo === undefined ? null : String(repliesTo),
  author: SAM,
  created: `2026-11-0${day}T10:00:00Z`,
  updated: null,
  body: plain(content),
  isWaiting: false,
  isInternal: false,
});

const shownComments = () =>
  within(screen.getByRole("region", { name: "Activity" }))
    .getAllByRole("article")
    .map((article) => article.querySelector(".rich-text")!.textContent);

test("adds the older comments above without moving what the user reads", async () => {
  backend.comments["2"] = [comment(3, "Third")];
  backend.olderComments["2"] = [comment(1, "First"), comment(2, "Second")];
  const user = await open();
  const page = screen.getByRole("article", { name: "DEMO-2" });
  // Every comment is 100 pixels high, and jsdom has no layout.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const comments = [...document.querySelectorAll(".activity article")];
    return { top: comments.indexOf(this) * 100 } as DOMRect;
  });
  page.scrollTop = 50;

  await user.click(screen.getByRole("button", { name: "Show 2 older comments" }));

  await waitFor(() => expect(shownComments()).toEqual(["First", "Second", "Third"]));
  expect(page.scrollTop).toBe(250);
  expect(screen.queryByRole("button", { name: /older/ })).toBeNull();
  expect(document.activeElement).toBe(page);
  vi.restoreAllMocks();

  // They are there again when the user comes back.
  await user.keyboard("{Escape}");
  expect(screen.queryByText("First")).toBeNull();
  await user.keyboard("{Meta>}{ArrowLeft}{/Meta}");
  await screen.findByText("First");
});

test("does not move the description when older comments appear next to it", async () => {
  backend.comments["2"] = [comment(3, "Third")];
  backend.olderComments["2"] = [comment(1, "First"), comment(2, "Second")];
  const user = await open();
  const page = screen.getByRole("article", { name: "DEMO-2" });
  // The description and the comments start at the same height, and jsdom has no layout.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const comments = [...document.querySelectorAll(".activity article")];
    return new DOMRect(0, Math.max(comments.indexOf(this), 0) * 100, 100, 100);
  });
  page.scrollTop = 50;

  await user.click(screen.getByRole("button", { name: "Show 2 older comments" }));

  await waitFor(() => expect(shownComments()).toEqual(["First", "Second", "Third"]));
  expect(page.scrollTop).toBe(50);
  expect(document.activeElement).toBe(page);
  vi.restoreAllMocks();
});

test("keeps all comments when a new one replaces the first of the latest", async () => {
  backend.comments["2"] = [comment(2, "Second")];
  backend.olderComments["2"] = [comment(1, "First")];
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Show 1 older comment" }));
  await screen.findByText("First");

  backend.comments["2"] = [comment(3, "Third")];
  backend.olderComments["2"] = [comment(1, "First"), comment(2, "Second")];
  backend.issues = ISSUES.map((issue) => ({ ...issue, updated: "2026-12-02T10:00:00Z" }));
  await finishSync({ changed: { issues: ["2"] } });

  await waitFor(() => expect(shownComments()).toEqual(["First", "Second", "Third"]));
});

const threads = () =>
  [...document.querySelectorAll(".thread")].map((thread) =>
    [...thread.querySelectorAll(":scope > p, .rich-text")].map(({ textContent }) => textContent),
  );

test("shows replies below the comment that they reply to", async () => {
  backend.comments["2"] = [
    comment(1, "First"),
    comment(2, "Second"),
    comment(3, "Reply", 1),
    comment(4, "Another reply", 1),
  ];
  backend.history["2"] = [change(3, NEW_STATUS)];
  const user = await open();

  const expected = [["First", "Reply", "Another reply"], ["Second"]];
  expect(threads()).toEqual(expected);
  within(screen.getByRole("group", { name: "Replies" })).getByText("Another reply");

  await user.click(show("All"));
  await waitFor(() => expect(shownChanges()).toHaveLength(1));
  expect(threads()).toEqual(expected);
  const order = [...document.querySelectorAll(".thread, .change")];
  expect(order.map(({ className }) => className)).toEqual(["thread", "thread", "change"]);
});

test("puts a reply below its comment as soon as that one is loaded", async () => {
  backend.comments["2"] = [comment(3, "Third"), comment(4, "Reply", 1)];
  backend.olderComments["2"] = [comment(1, "First"), comment(2, "Second")];
  const user = await open();
  expect(threads()).toEqual([["Third"], ["Reply to an earlier comment", "Reply"]]);
  const reply = screen.getByText("Reply", { ignore: "button" }).closest("article");

  await user.click(screen.getByRole("button", { name: "Show 2 older comments" }));

  await waitFor(() => expect(threads()).toEqual([["First", "Reply"], ["Second"], ["Third"]]));
  // The page can only keep its place at something that stays.
  expect(screen.getByText("Reply", { ignore: "button" }).closest("article")).toBe(reply);
});

test("keeps an old comment in sight when it has a new reply", async () => {
  const changes = Array.from({ length: 22 }, (_, day) => change(day + 5, NEW_STATUS));
  backend.comments["2"] = [
    comment(1, "First"),
    comment(2, "Second"),
    { ...comment(3, "Reply", 2), created: "2026-11-28T10:00:00Z" },
  ];
  backend.history["2"] = changes;
  const user = await open();

  await user.click(show("All"));

  await waitFor(() => expect(shownChanges()).toHaveLength(22));
  expect(threads()).toEqual([["Second", "Reply"]]);
  await user.click(show("Show older activity"));
  expect(threads()).toEqual([["First"], ["Second", "Reply"]]);
});

test("says why the older comments are missing", async () => {
  backend.comments["2"] = [comment(2, "Second")];
  backend.olderComments["2"] = new Error("Could not reach Jira.");
  const user = await open();

  await user.click(screen.getByRole("button", { name: "Show 1 older comment" }));

  await screen.findByText(/Could not reach Jira/);
  screen.getByRole("button", { name: "Show 1 older comment" });
});

test("does not show the older comments of an issue that the user has left", async () => {
  const { promise, resume } = pause();
  backend.olderComments["2"] = promise.then(() => [comment(1, "First")]);
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Show 1 older comment" }));

  await user.keyboard("j");
  await screen.findByText("Description 4");
  expect(screen.queryByRole("button", { name: /older comment/ })).toBeNull();
  await resume();
  expect(screen.queryByText("First")).toBeNull();
});

const value = (text: string, id: string | null = null) => ({ id, text });

const change = (day: number, ...items: HistoryItem[]): HistoryEntry => ({
  id: String(day),
  author: SAM,
  created: `2026-11-${String(day).padStart(2, "0")}T12:00:00Z`,
  items,
});

const NEW_STATUS = { field: "status", from: value("To Do", "1"), to: value("Done", "3") };

const activity = () => within(screen.getByRole("region", { name: "Activity" }));
const show = (name: string) => activity().getByRole("button", { name });

/** Without the names and the times. */
const shownChanges = () =>
  [...document.querySelectorAll(".change")].map((change) =>
    [...change.querySelectorAll("li")].map(({ textContent }) => textContent).join(", "),
  );

test("shows who has changed what in words for people", async () => {
  backend.issues = ISSUES.map((issue) => ({ ...issue, creator: ME, created: "2026-10-31T10:00Z" }));
  const day = { field: "duedate", from: null, to: value("2027-01-14 00:00:00.0", "2027-01-14") };
  const kitchen = "Parent values: Kitchen(10)";
  const time = value("14/Jan/27 9:30 AM", "2027-01-14T09:30:00.000+0000");
  backend.history["2"] = [
    change(1, NEW_STATUS, { field: "assignee", from: value("Demo Person", "me"), to: null }),
    change(2, day, { field: "Tasting", from: time, to: null }),
    change(3, { field: "timespent", from: value("0"), to: value("5400") }),
    change(
      4,
      { field: "IssueParentAssociation", from: null, to: null },
      { field: "Place", from: null, to: value(`${kitchen}Level 1 values: Shelf (left)(11)`) },
      { field: "Place", from: value(kitchen), to: null },
    ),
    change(5, { field: "description", from: value("Tea"), to: value("Tea\nand cake") }),
  ];
  const user = await open();
  expect(backend.requests).toEqual([]);

  await user.click(show("History"));

  await waitFor(() => expect(shownChanges()).toHaveLength(6));
  expect(document.querySelector(".change")!.textContent).toBe(
    `Demo Person created the issue ${fullDate("2026-10-31T10:00Z")}`,
  );
  expect(shownChanges().slice(1)).toEqual([
    "Status: To Do → Done, Assignee: Demo Person → None",
    `Due date: None → Thu 14 Jan 2027, Tasting: ${fullDate("2027-01-14T09:30:00Z")} → None`,
    "Time spent: 0m → 1h 30m",
    "Parent changed, Place: None → Kitchen › Shelf (left), Place: Kitchen → None",
    "Description changedBeforeTeaAfterTea\nand cake",
  ]);
  expect(activity().queryByRole("textbox")).toBeNull();
});

test("mixes comments and changes, and remembers the choice for other issues", async () => {
  backend.comments["2"] = [comment(1, "First"), comment(3, "Third")];
  backend.history["2"] = [change(2, NEW_STATUS)];
  backend.history["4"] = [change(5, NEW_STATUS)];
  const user = await open();

  await user.click(show("All"));

  await waitFor(() => expect(shownChanges()).toHaveLength(1));
  const order = [...document.querySelectorAll(".activity article, .change")];
  expect(order.map(({ className }) => className)).toEqual(["", "change", ""]);

  await user.keyboard("j");
  await screen.findByText("Description 4");
  await waitFor(() => expect(shownChanges()).toHaveLength(1));
  expect(show("All").getAttribute("aria-pressed")).toBe("true");
});

test("hides changes from before the oldest comment until that comment is there", async () => {
  backend.comments["2"] = [comment(5, "Fifth")];
  backend.olderComments["2"] = [comment(3, "Third"), comment(4, "Fourth")];
  backend.history["2"] = [change(2, NEW_STATUS), change(6, NEW_STATUS)];
  const user = await open();
  await user.click(show("All"));
  await waitFor(() => expect(shownChanges()).toHaveLength(1));
  // Someone deletes one, and the issue here still counts it.
  backend.olderComments["2"] = [comment(3, "Third")];

  await user.click(show("Show older activity"));

  await waitFor(() => expect(shownComments()).toEqual(["Third", "Fifth"]));
  expect(shownChanges()).toHaveLength(2);
  expect(activity().queryByRole("button", { name: /older/ })).toBeNull();
});

test("begins with the latest changes of a long history", async () => {
  const points = (day: number) => ({ field: "Points", from: null, to: value(String(day)) });
  backend.history["2"] = Array.from({ length: 22 }, (_, day) => change(day + 1, points(day + 1)));
  const user = await open();
  await user.click(show("History"));

  await waitFor(() => expect(shownChanges()).toHaveLength(20));
  expect(shownChanges()[0]).toBe("Points: None → 3");
  await user.click(show("Show 2 older changes"));
  expect(shownChanges()).toHaveLength(22);
  expect(document.activeElement).toBe(screen.getByRole("article", { name: "DEMO-2" }));
});

test("loads the history again after a change and says why it is missing", async () => {
  backend.history["2"] = new Error("Could not reach Jira.");
  const user = await open();
  await user.click(show("History"));
  await activity().findByText(/Could not reach Jira/);

  backend.history["2"] = [change(1, NEW_STATUS)];
  await user.click(show("Try again"));
  await waitFor(() => expect(shownChanges()).toHaveLength(1));
  expect(activity().queryByRole("alert")).toBeNull();

  backend.history["2"] = [change(1, NEW_STATUS), change(2, NEW_STATUS)];
  backend.issues = ISSUES.map((issue) => ({ ...issue, updated: "2026-12-02T10:00:00Z" }));
  await finishSync({ changed: { issues: ["2"] } });
  await waitFor(() => expect(shownChanges()).toHaveLength(2));

  // Nothing is new, so nobody has to ask Jira.
  const requests = backend.requests.length;
  await user.click(show("Comments"));
  await user.click(show("History"));
  expect(shownChanges()).toHaveLength(2);
  expect(backend.requests).toHaveLength(requests);
});

test("shows everything that is here even if Jira does not send the older comments", async () => {
  backend.comments["2"] = Array.from({ length: 9 }, (_, day) => comment(day + 1, `${day + 1}`));
  backend.olderComments["2"] = new Error("Could not reach Jira.");
  const beforeTheComments = { ...change(1, NEW_STATUS), id: "0", created: "2026-01-01T09:00:00Z" };
  const later = Array.from({ length: 15 }, (_, day) => change(day + 10, NEW_STATUS));
  backend.history["2"] = [beforeTheComments, ...later];
  const user = await open();
  await user.click(show("All"));
  await waitFor(() => expect(shownChanges()).toHaveLength(15));
  expect(shownComments()).toHaveLength(5);

  await user.click(show("Show older activity"));

  await activity().findByText(/Could not reach Jira/);
  expect(shownComments()).toHaveLength(9);
  expect(shownChanges()).toHaveLength(16);
});

test("leaves the comment field in its place when the history arrives", async () => {
  localStorage.setItem(`${SESSION.account} activity`, "all");
  backend.comments["2"] = [comment(1, "First")];
  const { promise, resume } = pause();
  backend.history["2"] = promise.then(() => [change(2, NEW_STATUS), change(3, NEW_STATUS)]);
  const user = await open();
  const page = screen.getByRole("article", { name: "DEMO-2" });
  await user.keyboard("c");
  // Every entry is 100 pixels high, the form is below them, and jsdom has no layout.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const entries = [...document.querySelectorAll(".activity article, .change")];
    const index = this.matches("form") ? entries.length : Math.max(entries.indexOf(this), 0);
    return new DOMRect(0, index * 100, 100, 100);
  });
  page.scrollTop = 50;

  await resume();
  await waitFor(() => expect(shownChanges()).toHaveLength(2));
  expect(page.scrollTop).toBe(250);
  vi.restoreAllMocks();
});

test("switches with the keyboard, and writing a comment leaves the history", async () => {
  const user = await open();
  await user.keyboard("{Shift>}H{/Shift}");
  expect(show("History").getAttribute("aria-pressed")).toBe("true");

  await user.keyboard("c");
  expect(show("Comments").getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Add a comment" }));
});
