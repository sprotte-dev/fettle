import { expect, test } from "vitest";
import type { AdfNode } from "./RichText";
import { toDocument, toText } from "./plainText";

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

test("shows formatted text without its formatting", () => {
  const item = (words: string) => ({ type: "listItem", content: [paragraph(text(words))] });
  const document = doc(
    paragraph(text("Ask "), { type: "mention", attrs: { id: "sam", text: "@Sam" } }),
    { type: "bulletList", content: [item("Fill it"), item("Switch it on")] },
    { type: "orderedList", attrs: { order: 3 }, content: [item("Wait")] },
    { type: "somethingNew" },
  );

  expect(toText(document)).toBe("Ask @Sam\n\n- Fill it\n- Switch it on\n\n3. Wait\n\n");
});
