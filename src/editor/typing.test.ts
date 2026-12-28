// @vitest-environment jsdom
import { AllSelection, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { afterEach, expect, test } from "vitest";
import type { AdfNode } from "../shared/RichText";
import { open, write } from "./adf";
import { withLists } from "./paste";
import { newState } from "./state";

let view: EditorView;
afterEach(() => view.destroy());

const text = (text: string, ...marks: string[]): AdfNode => ({
  type: "text",
  text,
  ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
});
const p = (...content: (AdfNode | string)[]): AdfNode => ({
  type: "paragraph",
  ...(content.length > 0 && {
    content: content.map((node) => (typeof node === "string" ? text(node) : node)),
  }),
});
const node = (type: string, ...content: AdfNode[]): AdfNode => ({ type, content });
const item = (...content: AdfNode[]) => node("listItem", ...content);
const doc = (...content: AdfNode[]): AdfNode => ({ type: "doc", version: 1, content });
// jsdom has no clipboard.
const PASTE = new Event("paste") as ClipboardEvent;
const ID = expect.any(String);

function start(...content: AdfNode[]) {
  view = new EditorView(document.body.appendChild(document.createElement("div")), {
    state: newState(open(content.length > 0 ? doc(...content) : null)!),
  });
}

const CODES: Record<string, number> = { "7": 55, "8": 56 };

/** Presses the keys in braces, such as "{Enter}" and "{Meta-Shift-8}", and types the rest. */
function type(keys: string) {
  for (const [part] of keys.matchAll(/\{[^}]+\}|[^]/g)) {
    const names = part.length > 1 ? part.slice(1, -1).split("-") : [part];
    const key = names.pop()!;
    if (part.length > 1) {
      const event = new KeyboardEvent("keydown", {
        key,
        keyCode: CODES[key] ?? 0,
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

test("keeps the brackets of an address, but not those around it", () => {
  const link = (href: string) => ({ ...text(href), marks: [{ type: "link", attrs: { href } }] });
  start();
  type("https://en.wikipedia.org/wiki/Tea_(drink) (https://example.com/tea). ");
  expect(content()).toEqual([
    p(link("https://en.wikipedia.org/wiki/Tea_(drink)"), " (", link("https://example.com/tea"), "). "),
  ]);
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
  expect(JSON.stringify(content())).toContain(":tea:");
});

const TABLE = node("table", node("tableRow", node("tableCell", p("cell"))));

test("deletes an unknown part only as a whole and never replaces it with text", () => {
  start(TABLE);
  expect(view.state.selection.toJSON()).toMatchObject({ type: "node" });
  type("a");
  expect(content()).toEqual([TABLE, p("a")]);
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
  view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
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
