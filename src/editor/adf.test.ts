import type { Node as EditorNode } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { expect, test } from "vitest";
import type { AdfNode } from "../shared/RichText";
import { open, write } from "./adf";
import { after, isSame, trim } from "./document";
import everything from "./fixtures/everything.json";
import fromJira from "./fixtures/from-jira.json";

const text = (text: string, ...marks: string[]): AdfNode => ({
  type: "text",
  text,
  ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
});
const paragraph = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
const doc = (...content: AdfNode[]): AdfNode => ({ type: "doc", version: 1, content });

/** The same document without what the editor remembers about where it came from. */
function rebuilt(document: AdfNode) {
  const copy = (node: EditorNode): EditorNode =>
    node.isText ? node.type.schema.text(node.text!, node.marks) : node.copy(node.content);
  const all = (node: EditorNode): EditorNode => {
    if (node.isText || node.isLeaf) return copy(node);
    const { type, attrs, marks } = node;
    return type.create(attrs, node.content.content.map(all), marks);
  };
  return write(all(open(document)!));
}

const typesIn = (document: AdfNode) => {
  const types: string[] = [];
  open(document)!.descendants((node) => {
    types.push(node.type.name);
  });
  return types;
};

test("edits everything that the editor can write itself", () => {
  expect(typesIn(everything).filter((type) => type.startsWith("kept"))).toEqual([]);
  expect(write(open(everything)!)).toBe(everything);
  expect(isSame(rebuilt(everything), everything)).toBe(true);
});

test("keeps what it does not know, whatever else changes", () => {
  const document = fromJira as AdfNode;
  expect(write(open(document)!)).toBe(document);
  expect(isSame(rebuilt(document), document)).toBe(true);

  // Text in front of everything, and in the last line.
  let state = EditorState.create({ doc: open(document) });
  state = state.apply(state.tr.insertText("New", 1).insertText("!", state.doc.content.size + 2));
  const changed = write(state.doc)!;
  const before = document.content!;
  const content = changed.content!;
  expect(content).toHaveLength(before.length);
  for (let index = 1; index < before.length - 1; index++)
    expect(content[index]).toBe(before[index]);
  expect(content[0].content!.slice(1)).toEqual(before[0].content!.slice(1));
  expect(content[before.length - 1]).toEqual({
    ...before[before.length - 1],
    content: [text("The end!")],
  });
});

test("survives strange documents", () => {
  const strange: AdfNode[] = [
    doc({ type: "hologram", attrs: { depth: 3 }, content: [paragraph(text("a"))] }),
    doc(paragraph({ type: "hologramInline" }, text("a"))),
    doc(paragraph({ ...text("a"), marks: [{ type: "glow", attrs: { strength: 1 } }] })),
    // Jira does not allow these, but they could be there.
    doc(paragraph(text("a", "code", "strong"))),
    doc({ type: "bulletList", content: [] }),
    doc({ type: "bulletList", content: [paragraph(text("a"))] }),
    doc({ type: "listItem", content: [paragraph(text("a"))] }),
    doc({ type: "blockquote", content: [{ type: "heading", attrs: { level: 1 } }] }),
    doc({ type: "heading", attrs: { level: 9 }, content: [text("a")] }),
    doc({ type: "heading", content: [text("a")] }),
    doc({ type: "codeBlock", content: [text("a", "strong")] }),
    doc({
      type: "taskList",
      attrs: { localId: "1" },
      content: [{ type: "blockTaskItem", content: [paragraph()] }],
    }),
    doc({ type: "taskList", content: [{ type: "taskItem", attrs: { state: "TODO" } }] }),
    doc({
      type: "orderedList",
      attrs: { order: "2" },
      content: [{ type: "listItem", content: [paragraph()] }],
    }),
    doc({ type: "mention", attrs: { id: "sam" } }),
    doc(paragraph({ type: "mention", attrs: { text: "@Sam" } })),
    doc(
      paragraph({
        type: "mention",
        attrs: { id: "sam" },
        marks: [{ type: "annotation", attrs: { id: "1" } }],
      }),
    ),
    doc({ ...paragraph(text("a")), somethingNew: true } as AdfNode),
    doc({ type: "paragraph", text: "a" }),
    doc({ type: "blockquote", content: [{ ...paragraph(), marks: [{ type: "alignment" }] }] }),
    { ...doc(paragraph(text("a"))), somethingNew: true } as AdfNode,
    { type: "doc", content: [paragraph(text("a"))] },
  ];
  for (const document of strange) {
    expect(write(open(document)!)).toBe(document);
    expect(isSame(rebuilt(document), document)).toBe(true);
  }
});

test("refuses what is no document at all", () => {
  expect(open({ type: "paragraph" })).toBeUndefined();
  expect(open({ type: "doc", content: "text" } as unknown as AdfNode)).toBeUndefined();
});

test("treats only documents as the same that mean the same", () => {
  const one = doc(paragraph(text("a"), text("b")), { type: "rule", attrs: {}, marks: [] });
  const other = { content: [paragraph(text("ab")), { type: "rule" }], version: 1, type: "doc" };
  expect(isSame(one, other)).toBe(true);
  expect(isSame(null, doc(paragraph()))).toBe(true);

  expect(isSame(doc(paragraph(text("a"))), doc(paragraph(text("a", "em"))))).toBe(false);
  expect(isSame(doc({ type: "rule", attrs: { a: 1 } }), doc({ type: "rule" }))).toBe(false);
  expect(isSame(null, doc({ type: "rule" }))).toBe(false);
});

test("finds what was written after a comment was sent", () => {
  const sent = doc(paragraph(text("First")));
  expect(after(sent, sent)).toBeNull();
  expect(after(sent, doc(paragraph(text("First")), paragraph()))).toBeNull();
  expect(after(sent, doc(paragraph(text("FirstSecond"))))).toEqual(doc(paragraph(text("Second"))));
  expect(after(sent, doc(paragraph(text("First")), paragraph(text("Second"))))).toEqual(
    doc(paragraph(text("Second"))),
  );
  expect(after(sent, doc(paragraph(text("First"), text("Second", "em"))))).toEqual(
    doc(paragraph(text("Second", "em"))),
  );
  const other = doc(paragraph(text("Second")));
  expect(after(sent, other)).toEqual(other);
  expect(after(null, other)).toBe(other);
});

test("leaves out empty lines around a comment", () => {
  const filled = paragraph(text("a"));
  expect(trim(doc(paragraph(), filled, paragraph(), filled, paragraph(text(" "))))).toEqual(
    doc(filled, paragraph(), filled),
  );
  expect(trim(doc(paragraph()))).toBeNull();
});
