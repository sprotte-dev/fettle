// @vitest-environment jsdom
import type { Attrs } from "prosemirror-model";
import { AllSelection, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { afterEach, expect, test, vi } from "vitest";
import type { AdfNode } from "../shared/RichText";
import { open, write } from "./adf";
import { linkAddress, setLink } from "./commands";
import { insertPictures, withLists } from "./paste";
import { placeholder } from "./pictures";
import { newState } from "./state";
import { doc, text } from "./testing";

let view: EditorView;
let account = "";
afterEach(() => {
  view.destroy();
  account = "";
});

const p = (...content: (AdfNode | string)[]): AdfNode => ({
  type: "paragraph",
  ...(content.length > 0 && {
    content: content.map((node) => (typeof node === "string" ? text(node) : node)),
  }),
});
const node = (type: string, ...content: AdfNode[]): AdfNode => ({ type, content });
const item = (...content: AdfNode[]) => node("listItem", ...content);
// jsdom has no clipboard.
const PASTE = new Event("paste") as ClipboardEvent;
const ID = expect.any(String);

function start(...content: AdfNode[]) {
  view = new EditorView(document.body.appendChild(document.createElement("div")), {
    state: newState(open(content.length > 0 ? doc(...content) : null)!, account),
  });
}

function type(keys: string) {
  for (const [part] of keys.matchAll(/\{[^}]+\}|[^]/g)) {
    const names = part.length > 1 ? part.slice(1, -1).split("-") : [part];
    const key = names.pop()!;
    if (part.length > 1) {
      const event = new KeyboardEvent("keydown", {
        key,
        ctrlKey: names.includes("Mod"),
        shiftKey: names.includes("Shift"),
        altKey: names.includes("Alt"),
      });
      view.someProp("handleKeyDown", (handle) => handle(view, event));
      continue;
    }
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(key);
    if (!view.someProp("handleTextInput", (handle) => handle(view, from, to, key, insert))) {
      view.dispatch(insert());
    }
  }
}

const content = () => write(view.state.doc)?.content;

function select(words: string) {
  view.state.doc.descendants((node, pos) => {
    const index = node.isText ? node.text!.indexOf(words) : -1;
    if (index < 0) return;
    const { tr } = view.state;
    const from = pos + index;
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from, from + words.length)));
  });
}

test.each<[string, AdfNode[]]>([
  ["## Tea", [{ ...node("heading", text("Tea")), attrs: { level: 2 } }]],
  ["- a{Enter}b", [node("bulletList", item(p("a")), item(p("b")))]],
  ["* a{Enter}{Enter}b", [node("bulletList", item(p("a"))), p("b")]],
  ["- a{Enter}{Tab}b", [node("bulletList", item(p("a"), node("bulletList", item(p("b")))))]],
  ["1. a", [node("orderedList", item(p("a")))]],
  ["4. a", [{ ...node("orderedList", item(p("a"))), attrs: { order: 4 } }]],
  ["> a", [node("blockquote", p("a"))]],
  [
    "```rust {Enter}a{Enter}b",
    [{ ...node("codeBlock", text("\na\nb")), attrs: { language: "rust" } }],
  ],
  ["```{Enter}a{Enter}{Enter}{Enter}b", [node("codeBlock", text("a")), p("b")]],
  ["---a", [{ type: "rule" }, p("a")]],
  ["a **b** c", [p("a ", text("b", "strong"), " c")]],
  ["a *b* c", [p("a ", text("b", "em"), " c")]],
  ["_b c_ d", [p(text("b c", "em"), " d")]],
  ["a_b_c", [p("a_b_c")]],
  ["2 * 3 * 4", [p("2 * 3 * 4")]],
  ["~~b~~`c*d*`", [p(text("b", "strike"), text("c*d*", "code"))]],
  ["a{Shift-Enter}b", [p("a", { type: "hardBreak" }, "b")]],
  ["{Mod-b}a{Mod-b}b", [p(text("a", "strong"), "b")]],
  ["a{Mod-Shift-8}", [node("bulletList", item(p("a")))]],
  ["a{Mod-Shift-8}{Mod-Shift-7}", [node("orderedList", item(p("a")))]],
  ["# a{Mod-Shift-8}", [node("bulletList", item(p("a")))]],
  ["a{Mod-Shift-8}{Mod-Shift-8}", [p("a")]],
  ["- {Backspace}a", [p("- a")]],
])("typing %s", (keys, expected) => {
  start();
  type(keys);
  expect(content()).toEqual(expected);
});

test("makes tasks with a number each", () => {
  start();
  type("[] a{Enter}b{Enter}{Tab}c{Enter}{Enter}{Enter}d");
  const task = (words: string) => ({
    ...node("taskItem", text(words)),
    attrs: { localId: ID, state: "TODO" },
  });
  const attrs = { localId: ID };
  expect(content()).toEqual([
    { ...node("taskList", task("a"), task("b"), { ...node("taskList", task("c")), attrs }), attrs },
    p("d"),
  ]);
  const ids = JSON.stringify(content()).match(/[\da-f-]{36}/g)!;
  expect(new Set(ids).size).toBe(5);
});

test.each(["- [x]", "1. [X]"])("keeps the checked state when typing %s in a list", (marker) => {
  start();
  type(marker + " tea");
  expect(content()).toEqual([
    {
      type: "taskList",
      attrs: { localId: ID },
      content: [{ ...node("taskItem", text("tea")), attrs: { state: "DONE", localId: ID } }],
    },
  ]);
});

test.each(["[] ", "[ ] ", "[x] "])("Backspace restores the task marker %j", (marker) => {
  start();
  type(marker);
  expect(view.state.selection.$from.parent.type.name).toBe("taskItem");
  type("{Backspace}");
  expect(content()).toEqual([p(marker)]);
});

test("Backspace restores a single Jira list after turning its middle item into a task", () => {
  const list = (middle: string) => ({
    ...node("bulletList", item(p("a")), item(p(middle)), item(p("c"))),
    attrs: { localId: "original" },
  });
  start(list("b"));
  select("b");
  type("[x] ");
  expect(content()).toEqual([
    { ...node("bulletList", item(p("a"))), attrs: { localId: "original" } },
    {
      type: "taskList",
      attrs: { localId: ID },
      content: [{ type: "taskItem", attrs: { state: "DONE", localId: ID } }],
    },
    node("bulletList", item(p("c"))),
  ]);
  type("{Backspace}");
  expect(content()).toEqual([list("[x] ")]);
});

test("makes links of addresses and of Markdown", () => {
  start();
  type("See https://a.example/b. Or [this](https://c.example) [no](javascript:x)");
  const link = (words: string, href: string) => ({
    ...text(words),
    marks: [{ type: "link", attrs: { href } }],
  });
  expect(content()).toEqual([
    p(
      "See ",
      link("https://a.example/b", "https://a.example/b"),
      ". Or ",
      link("this", "https://c.example/"),
      " [no](javascript:x)",
    ),
  ]);
});

test("leaves Markdown intact when only a mention is inside the brackets", () => {
  const mention = { type: "mention", attrs: { id: "sam", text: "@Sam" } };
  start(p("[", mention, "](https://a.example/"));
  type(")");
  expect(view.dom.querySelector("a")).toBeNull();
  const saved = write(view.state.doc);
  expect(saved).toEqual(doc(p("[", mention, "](https://a.example/)")));
  expect(open(saved)?.eq(view.state.doc)).toBe(true);
});

test("Markdown links only the text around a mention and survives a Jira round trip", () => {
  const mention = { type: "mention", attrs: { id: "sam", text: "@Sam" } };
  start(p("[a", mention, "b](https://a.example/"));
  type(")");
  const link = { type: "link", attrs: { href: "https://a.example/" } };
  const saved = write(view.state.doc);
  const linked = (value: string) => ({ ...text(value), marks: [link] });
  expect(saved).toEqual(doc(p(linked("a"), mention, linked("b"))));
  expect(open(saved)?.eq(view.state.doc)).toBe(true);
});

test("keeps the brackets of an address, but not those around it", () => {
  const link = (href: string) => ({ ...text(href), marks: [{ type: "link", attrs: { href } }] });
  start();
  type("https://en.wikipedia.org/wiki/Tea_(drink) (https://example.com/tea). ");
  expect(content()).toEqual([
    p(
      link("https://en.wikipedia.org/wiki/Tea_(drink)"),
      " (",
      link("https://example.com/tea"),
      "). ",
    ),
  ]);
});

test("trims long runs of punctuation while keeping balanced parentheses in links", () => {
  const href = "https://a.example/(tea)";
  const suffix = ").".repeat(15000);
  start(p(href + suffix));
  type(" ");
  expect(content()).toEqual([
    p({ ...text(href), marks: [{ type: "link", attrs: { href } }] }, suffix + " "),
  ]);
});

test("finalizes only a complete address at the cursor on blur or send", () => {
  start(p("https://a.com here"));
  const cursor = (pos: number) =>
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
  cursor(10);
  expect(linkAddress(view.state, view.dispatch)).toBe(false);
  cursor(14);
  expect(linkAddress(view.state, view.dispatch)).toBe(true);
  const link = { type: "link", attrs: { href: "https://a.com/" } };
  expect(content()).toEqual([p({ ...text("https://a.com"), marks: [link] }, " here")]);
});

test.each([" ", "{Enter}"])("typing %j creates an address boundary", (key) => {
  start(p("https://a.com"));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 10)));
  type(key);
  const link = { type: "link", attrs: { href: "https://a/" } };
  const linked = { ...text("https://a"), marks: [link] };
  expect(content()).toEqual(key === " " ? [p(linked, " .com")] : [p(linked), p(".com")]);
});

test("cuts and pastes what it only passes on", () => {
  const link = { type: "link", attrs: { href: "/browse/A-1", title: "Tea" } };
  const centered = {
    ...p("a", { type: "text", text: "b", marks: [link] }),
    marks: [{ type: "alignment", attrs: { align: "center" } }],
  };
  const code = { ...node("codeBlock", text("c")), attrs: { language: "js", uniqueId: "x" } };
  start(centered, code, p("end"));
  const all = content();
  view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
  const { dom } = view.serializeForClipboard(view.state.selection.content());
  view.dispatch(view.state.tr.deleteSelection());
  view.pasteHTML(dom.innerHTML, PASTE);
  expect(content()).toEqual(all);
});

test("keeps an emoji of Jira and copies it as a character", () => {
  const name = ":check_mark:";
  const emoji = {
    type: "emoji",
    attrs: { id: "atlassian-check_mark", shortName: name, text: name },
  };
  start(p("Lid ", emoji));
  type(" yes");
  expect(content()).toEqual([p("Lid ", emoji, " yes")]);

  const { dom, text } = view.serializeForClipboard(view.state.doc.slice(0));
  expect(text).toBe("Lid ✅ yes");
  expect(dom.textContent).toBe("Lid ✅ yes");
  view.dispatch(view.state.tr.delete(0, view.state.doc.content.size));
  view.pasteHTML(dom.innerHTML, PASTE);
  expect(content()).toEqual([p("Lid ", emoji, " yes")]);
});

test("moves a centered paragraph into a list without what Jira refuses there", () => {
  const centered = { ...p("a"), marks: [{ type: "alignment", attrs: { align: "center" } }] };
  start(centered);
  type("{Mod-Shift-8}");
  expect(content()).toEqual([node("bulletList", item(p("a")))]);
});

test("undoes and redoes", () => {
  start(p("a"));
  type("b{Mod-z}");
  expect(content()).toEqual([p("a")]);
  type("{Mod-Shift-z}");
  expect(content()).toEqual([p("ab")]);
});

test("does not turn a mention into code, which would remove it", () => {
  const mention = { type: "mention", attrs: { id: "1", text: "@Sam" } };
  start(p("a ", mention));
  type("```{Enter}");
  expect(content()).toEqual([p("a ", mention, "```"), p()]);

  view.destroy();
  start(p(mention, " hi"));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
  type("``` ");
  expect(content()).toEqual([p("``` ", mention, " hi")]);

  view.destroy();
  const emoji = { type: "emoji", attrs: { shortName: ":tea:" } };
  start(p(emoji));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
  type("```{Enter}");
  expect(content()).toEqual([p("```"), p(emoji)]);
});

const TABLE = node("table", node("tableRow", node("tableCell", p("cell"))));

function startDrag() {
  let html = "";
  const dataTransfer = {
    files: [],
    clearData() {},
    setData(type: string, value: string) {
      if (type === "text/html") html = value;
    },
  };
  view.posAtCoords = () => ({ pos: view.state.selection.from, inside: -1, affinity: 0 });
  view.dispatchEvent(Object.assign(new Event("dragstart"), { dataTransfer }));
  return html;
}

test("canceling a text drag preserves a Jira table on the clipboard", () => {
  start(TABLE, p("tea"));
  const { dom } = view.serializeForClipboard(view.state.doc.slice(0, 1));
  select("tea");
  expect(startDrag()).toContain("tea");
  view.dispatchEvent(new Event("dragend"));
  view.pasteHTML(dom.innerHTML, PASTE);
  expect(content()).toEqual([TABLE, TABLE]);
});

test("dragged HTML carries private Jira attributes only until the drag ends", () => {
  const href = "https://a.example/";
  const link = { type: "link", attrs: { href, title: "Private" } };
  const linked = p({ ...text("tea"), marks: [link] });
  start(linked, p("during"), p("after"));
  select("tea");
  const html = startDrag();
  select("during");
  view.pasteHTML(html, PASTE);
  view.dispatchEvent(new Event("dragend"));
  select("after");
  view.pasteHTML(html, PASTE);
  const simple = { ...text("tea"), marks: [{ type: "link", attrs: { href } }] };
  expect(content()).toEqual([linked, linked, p(simple)]);
});

test("selects an unknown block and preserves it when typing", () => {
  start(TABLE);
  expect(view.state.selection.toJSON()).toMatchObject({ type: "node" });
  type("a");
  expect(content()).toEqual([TABLE, p("a")]);
});

const address = "https://a.example/";
test.each<[string, AdfNode[]]>([
  ["a table", [TABLE, p(address)]],
  ["an emoji", [p({ type: "emoji", attrs: { shortName: ":tea:" } }, address)]],
  [
    "a different link destination",
    [p({ ...text(address), marks: [{ type: "link", attrs: { href: "https://b.example/" } }] })],
  ],
  ["bold formatting", [p(text(address, "strong"))]],
])("preserves %s when cutting and pasting a URL", (_, blocks) => {
  start(...blocks);
  view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
  const { dom } = view.serializeForClipboard(view.state.selection.content());
  view.dispatch(view.state.tr.deleteSelection());
  view.pasteHTML(dom.innerHTML, PASTE);
  expect(content()).toEqual(blocks);
});

test.each<[string, AdfNode[]]>([
  [" ", [p("a c")]],
  ["\t", [p("a\tc")]],
  ["\r\n", [p("a", { type: "hardBreak" }, "c")]],
  ["\n\n", [p("a"), p("c")]],
])("replaces a selection with pasted whitespace %j", (space, expected) => {
  start(p("abc"));
  select("b");
  view.pasteText(space, PASTE);
  expect(content()).toEqual(expected);
});

test.each<[string, string | null]>([
  ["<pre><code>", null],
  ['<pre><code class="not-language-python">', null],
  ['<pre class="language-c++"><code>', "c++"],
  ['<pre><code class="highlight language-rust more">', "rust"],
])("reads the language from class tokens in %s", (tags, language) => {
  start();
  const code = 'const s = "language-java"';
  view.pasteHTML(tags + code + "</code></pre>", PASTE);
  const block = node("codeBlock", text(code));
  expect(content()).toEqual([language ? { ...block, attrs: { language } } : block]);
});

test("pastes only what Jira knows", () => {
  start();
  view.pasteHTML(
    `<h2 onclick="x()">Tea</h2><script>x()</script><p style="color:red">a <b>b</b>
     <a href="javascript:x()">c</a><img src="x"></p>
     <table><tr><td>d</td></tr></table><div data-kepttop="1">e</div>`,
    PASTE,
  );
  expect(content()).toEqual([
    { ...node("heading", text("Tea")), attrs: { level: 2 } },
    p("a ", text("b", "strong"), " c"),
    p("d"),
    p("e"),
  ]);
});

test("pastes plain text with its lines and copies formatted text as plain text", () => {
  start();
  view.pasteText("a\r\nb\r\n\r\nc", PASTE);
  expect(content()).toEqual([p("a", { type: "hardBreak" }, "b"), p("c")]);
  expect(view.serializeForClipboard(view.state.doc.slice(0)).text).toBe("a\nb\n\nc");
});

test("pastes an address onto selected text as a link", () => {
  start(p("a tea b"));
  select("tea");
  view.pasteText("https://a.example/", PASTE);
  expect(content()).toEqual([
    p(
      "a ",
      { ...text("tea"), marks: [{ type: "link", attrs: { href: "https://a.example/" } }] },
      " b",
    ),
  ]);
});

test.each([0, 10])("leaves an invalid Word level %i and its marker alone", (level) => {
  start();
  view.pasteHTML(
    `<p style="mso-list:l0 level${level} lfo1"><span style="mso-list:Ignore">1. </span>tea</p>`,
    PASTE,
  );
  expect(content()).toEqual([p("1. tea")]);
});

test("keeps Word siblings together when a copied list starts below level one", () => {
  start();
  const line = (level: number, words: string) =>
    `<p style="mso-list:l0 level${level} lfo1">${words}</p>`;
  const first = line(2, "tea") + line(2, "milk") + line(4, "cold") + line(2, "water");
  view.pasteHTML(first + "<p>or</p>" + line(3, "juice"), PASTE);
  const milk = item(p("milk"), node("bulletList", item(p("cold"))));
  expect(content()).toEqual([
    node("bulletList", item(p("tea")), milk, item(p("water"))),
    p("or"),
    node("bulletList", item(p("juice"))),
  ]);
});

test("understands the lists of Word", () => {
  start();
  const line = (level: number, marker: string, words: string) =>
    `<p class=MsoListParagraph style='margin-left:36pt;mso-list:l0 level${level} lfo1'><![if !supportLists]>` +
    `<span><span style='mso-list:Ignore'>${marker}<span>&nbsp;&nbsp; </span></span></span><![endif]>${words}</p>`;
  const html = `<p>Buy</p>${line(1, "·", "tea")}${line(2, "o", "green")}${line(1, "·", "milk")}<p>Then</p>${line(1, "1.", "boil")}`;
  expect(withLists("<p>a</p>")).toBe("<p>a</p>");
  view.pasteHTML(html, PASTE);
  expect(content()).toEqual([
    p("Buy"),
    node("bulletList", item(p("tea"), node("bulletList", item(p("green")))), item(p("milk"))),
    p("Then"),
    node("orderedList", item(p("boil"))),
  ]);
});

test("Enter beside a selected table creates a paragraph", () => {
  start(TABLE);
  type("{Enter}");
  expect(content()).toEqual([TABLE, p()]);
});

test("rendering a link does not register its private attributes for paste", () => {
  const href = "https://a.example/";
  const link = { type: "link", attrs: { href, title: "Private" } };
  start(p({ ...text("tea"), marks: [link] }));
  const html = view.dom.innerHTML;
  view.destroy();
  start();
  view.pasteHTML(html, PASTE);
  expect(content()).toEqual([p({ ...text("tea"), marks: [{ type: "link", attrs: { href } }] })]);
});

test("what only one Jira site knows stays there, but not the text", () => {
  const href = "https://a.example/";
  const simple = { type: "link", attrs: { href } };
  const link = { type: "link", attrs: { href, title: "Private" } };
  const picture = placeholder("tea.png");
  const centered = { marks: [{ type: "alignment", attrs: { align: "center" } }] };
  const linked = (link: AdfNode) => p({ ...text("tea"), marks: [link] });
  account = "here";
  start({ ...linked(link), ...centered }, picture, p());
  const all = content();
  const html = view.serializeForClipboard(view.state.doc.slice(0)).dom.innerHTML;
  select("tea");
  const dragged = startDrag();
  view.destroy();

  account = "there";
  for (const pasted of [html, dragged]) {
    start();
    view.pasteHTML(pasted, PASTE);
    expect(content()![0]).toEqual(linked(simple));
    expect(JSON.stringify(content())).not.toMatch(/fettlePicture|tea\.png/);
    view.destroy();
  }

  account = "here";
  start();
  view.pasteHTML(html, PASTE);
  expect(content()).toEqual(all);
});

test("another Jira site gets the text of a table, and the formatting that it knows", () => {
  const cell = (words: string) => node("tableCell", p(words));
  const table = node("table", node("tableRow", cell("green"), cell("black")));
  const red = { type: "textColor", attrs: { color: "#ff0000" } };
  const sub = { type: "subsup", attrs: { type: "sub" } };
  const note = { type: "annotation", attrs: { id: "only-here", annotationType: "inlineComment" } };
  const marked = (...marks: AdfNode["marks"] & object) => p("H", { ...text("2"), marks }, "O");
  account = "here";
  const file = node("mediaGroup", { type: "media", attrs: { type: "file", id: "only-here" } });
  start(table, file, marked(red, sub, note));
  const all = content();
  const html = view.serializeForClipboard(view.state.doc.slice(0)).dom.innerHTML;
  view.destroy();
  start();
  view.pasteHTML(html, PASTE);
  expect(content()).toEqual(all);
  view.destroy();

  account = "there";
  start();
  view.pasteHTML(html, PASTE);
  const words = ["green", "black", "Content from Jira"];
  expect(content()).toEqual([...words.map((word) => p(word)), marked(red, sub)]);
});

test.each(["water", "tea"])("a part of a list (%s) leaves its hidden attributes", (words) => {
  const attrs = { localId: "only-here" };
  const task = node("taskItem", text("Boil water"));
  account = "here";
  start(
    { ...node("taskList", { ...task, attrs: { ...attrs, state: "DONE" } }), attrs },
    { ...node("bulletList", item(p("tea"))), attrs },
  );
  select(words);
  const html = view.serializeForClipboard(view.state.selection.content()).dom.innerHTML;
  expect(html).not.toContain("only-here");
  view.destroy();

  const paste = () => {
    start();
    view.pasteHTML(html, PASTE);
    return JSON.stringify(content());
  };
  expect(paste()).toContain("only-here");
  view.destroy();
  account = "there";
  const other = paste();
  expect(other).toMatch(new RegExp(`List".*${words}`));
  expect(other).not.toContain("only-here");
  view.destroy();
  // After another copy, no name is known any more, and each new list gets its own ID.
  start();
  view.serializeForClipboard(view.state.doc.slice(0));
  view.destroy();
  const names: string[] = html.match(/[\da-f-]{36}/g)!;
  expect(names.filter((name) => paste().includes(name))).toEqual([]);
});

test("parts of two items keep the hidden attributes of their list", () => {
  const attrs = { localId: "x" };
  start({ ...node("bulletList", item(p("green")), item(p("black"))), attrs });
  const { doc } = view.state;
  const html = view.serializeForClipboard(doc.slice(5, doc.content.size - 5, true)).dom.innerHTML;
  const pasted = vi.fn((_: Attrs) => true);
  view.setProps({ handlePaste: (...[, , slice]) => pasted(slice.content.firstChild!.attrs) });
  view.pasteHTML(html, PASTE);
  expect(pasted).toHaveBeenCalledExactlyOnceWith({ extra: { attrs } });
});

test("only the latest copy carries private Jira attributes between views", () => {
  const href = "https://a.example/";
  const link = { type: "link", attrs: { href, title: "Private" } };
  const linked = p({ ...text("tea"), marks: [link] });
  start(linked);
  const html = view.serializeForClipboard(view.state.doc.slice(0)).dom.innerHTML;
  expect(html).not.toContain("Private");
  view.destroy();

  start(p("other"));
  view.pasteHTML(html, PASTE);
  expect(content()).toEqual([p("other"), linked]);
  view.destroy();

  start(p("new"));
  view.serializeForClipboard(view.state.doc.slice(0));
  view.pasteHTML(html, PASTE);
  const simple = { ...text("tea"), marks: [{ type: "link", attrs: { href } }] };
  expect(content()).toEqual([p("new"), p(simple)]);
});

test.each(["paste", "command"])("%s links only text around inline atoms", (action) => {
  const mention = {
    type: "mention",
    attrs: { id: "sam", text: "@Sam" },
    marks: [{ type: "annotation", attrs: { id: "note" } }],
  };
  const href = "https://a.example/";
  const apply = () => {
    if (action === "paste") view.pasteText(href, PASTE);
    else setLink(href)(view.state, view.dispatch);
  };
  const emoji = { type: "emoji", attrs: { shortName: ":tea:" } };
  start(p("a", mention, emoji, "b"));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2, 3)));
  apply();
  expect(view.dom.querySelector("a")).toBeNull();
  expect(content()).toEqual([p("a", mention, emoji, "b")]);

  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5)));
  apply();
  const linked = (value: string) => ({
    ...text(value),
    marks: [{ type: "link", attrs: { href } }],
  });
  expect(content()).toEqual([p(linked("a"), mention, emoji, linked("b"))]);
  expect([...view.dom.querySelectorAll("a")].map((link) => link.textContent)).toEqual(["a", "b"]);
});

const shown = placeholder("tea.png");
const task = (text_: string, localId: string) => ({
  ...node("taskItem", text(text_)),
  attrs: { state: "TODO", localId },
});

test.each<[string, AdfNode[], number, AdfNode[]]>([
  ["at the end", [p("ab")], 0, [p("ab"), shown, p("!")]],
  ["in the middle", [p("ab")], 1, [p("a"), shown, p("!b")]],
  ["in front of the next text", [p("ab"), p("c")], 3, [p("ab"), shown, p("!c")]],
  [
    "in a list",
    [node("bulletList", item(p("a")))],
    0,
    [node("bulletList", item(p("a"), shown, p("!")))],
  ],
  ["in a quote", [node("blockquote", p("a"))], 0, [node("blockquote", p("a"), shown, p("!"))]],
  ["behind code", [node("codeBlock", text("a"))], 0, [node("codeBlock", text("a")), shown, p("!")]],
  [
    "between tasks",
    [{ ...node("taskList", task("a", "1"), task("b", "2")), attrs: { localId: "3" } }],
    3,
    [
      { ...node("taskList", task("a", "1")), attrs: { localId: "3" } },
      shown,
      p("!"),
      { ...node("taskList", task("b", "2")), attrs: { localId: ID } },
    ],
  ],
])("puts a picture %s and goes on behind it", (_, before, back, after) => {
  start(...before);
  const { tr, selection } = view.state;
  view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(selection.from - back), -1)));
  insertPictures(view, [shown]);
  type("!");
  expect(content()).toEqual(after);
});

test("replaces an empty line and selected text with a picture", () => {
  start(p("a"));
  type("{Enter}");
  insertPictures(view, [shown]);
  expect(content()).toEqual([p("a"), shown, p()]);

  view.destroy();
  start(p("tea time"));
  select("tea ");
  insertPictures(view, [shown]);
  type("!");
  expect(content()).toEqual([shown, p("!time")]);
});

test("drops a picture between two blocks without an empty line", () => {
  start(node("bulletList", item(p("a")), item(p("b"))), p("c"));
  insertPictures(view, [shown], 5);
  type("!");
  expect(content()).toEqual([node("bulletList", item(p("a"), shown), item(p("!b"))), p("c")]);
  insertPictures(view, [shown], view.state.doc.content.size);
  type("?");
  expect(content()?.slice(1)).toEqual([p("c"), shown, p("?")]);

  start(shown, p("a"));
  insertPictures(view, [shown], 0);
  type("!");
  expect(content()).toEqual([shown, shown, p("!a")]);
});
