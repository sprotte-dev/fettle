import { expect, test } from "vitest";
import type { AdfNode } from "./RichText";
import { isPlain, toDocument, toText } from "./plainText";

const text = (text: string): AdfNode => ({ type: "text", text });
const paragraph = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
const doc = (...content: AdfNode[]): AdfNode => ({ type: "doc", version: 1, content });
const br: AdfNode = { type: "hardBreak" };

test("turns text into paragraphs and lines and back", () => {
  const document = doc(paragraph(text("Order tea."), br, text("And milk.")), paragraph(text("Thanks")));

  expect(toDocument("Order tea.\nAnd milk.\n\nThanks")).toEqual(document);
  expect(toText(document)).toBe("Order tea.\nAnd milk.\n\nThanks");
  expect(toDocument(" \n ")).toBeNull();
  for (const text of ["a\n\n\nb", "a\n\n\n\nb", "\n a ", "a\n"]) {
    expect(toText(toDocument(text))).toBe(text);
  }
});

test("only calls a document plain when nothing gets lost", () => {
  expect(isPlain(null)).toBe(true);
  expect(isPlain(doc())).toBe(true);
  expect(isPlain(doc({ type: "paragraph" }))).toBe(true);
  expect(isPlain(doc(paragraph(text("a")), paragraph(), paragraph(text("b"), br, text("c"))))).toBe(true);
  // What editors add without a meaning, in any order.
  const numbered = { attrs: { localId: "1" }, content: [{ text: "a", type: "text", marks: [] }], type: "paragraph" };
  expect(isPlain({ type: "doc", content: [numbered] })).toBe(true);

  expect(isPlain(doc(paragraph({ ...text("a"), marks: [{ type: "strong" }] })))).toBe(false);
  expect(isPlain(doc(paragraph({ type: "mention", attrs: { id: "sam" } })))).toBe(false);
  expect(isPlain(doc({ type: "bulletList", content: [] }))).toBe(false);
  expect(isPlain(doc({ type: "heading", attrs: { level: 1 }, content: [text("a")] }))).toBe(false);
  // Two breaks in a row would come back as a new paragraph.
  expect(isPlain(doc(paragraph(text("a"), br, br, text("b"))))).toBe(false);
});
