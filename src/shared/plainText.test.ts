import { expect, test } from "vitest";
import type { AdfNode } from "./RichText";
import { toDocument, toText } from "./plainText";

const text = (text: string): AdfNode => ({ type: "text", text });
const paragraph = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
const doc = (...content: AdfNode[]): AdfNode => ({ type: "doc", version: 1, content });
const br: AdfNode = { type: "hardBreak" };

test("turns text into paragraphs and lines and back", () => {
  const document = doc(
    paragraph(text("Order tea."), br, text("And milk.")),
    paragraph(text("Thanks")),
  );

  expect(toDocument("Order tea.\nAnd milk.\n\nThanks")).toEqual(document);
  expect(toText(document)).toBe("Order tea.\nAnd milk.\n\nThanks");
  expect(toDocument(" \n ")).toBeNull();
  for (const text of ["a\n\n\nb", "a\n\n\n\nb", "\n a ", "a\n"]) {
    expect(toText(toDocument(text))).toBe(text);
  }
});

test("shows emojis as characters where one exists", () => {
  const emoji = (id: string | undefined, shortName: string, text?: string): AdfNode => ({
    type: "emoji",
    attrs: { id, shortName, text },
  });
  const own = (name: string) => emoji(`atlassian-${name}`, `:${name}:`, `:${name}:`);

  expect(toText(own("check_mark"))).toBe("✅");
  expect(toText(own("1_one_circle_red"))).toBe("1️⃣");
  expect(toText(own("red_star"))).toBe("red ★");
  expect(toText(own("12_twelve_square_teal"))).toBe("⑫");
  expect(toText(emoji("1f375", ":tea:", "🍵"))).toBe("🍵");
  expect(toText(emoji(undefined, ":info:", ""))).toBe("ℹ️");
  // Fettle has no character for a logo, and does not know what a company has added.
  expect(toText(own("logo_jira"))).toBe(":logo_jira:");
  expect(toText(emoji("5f1c-kettle", ":check_mark:", ":check_mark:"))).toBe(":check_mark:");
  expect(toText(emoji(undefined, ":constructor:"))).toBe(":constructor:");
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
