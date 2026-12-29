// Turns documents into plain text and back. `document` in change.rs does the same for old comments.
import { emojiText } from "./emojis";
import type { AdfNode } from "./RichText";

/** An empty line separates paragraphs. Formatting gets lost, so this is only for showing the text. */
export function toText(node: AdfNode | null): string {
  if (!node) return "";
  const { type, attrs = {}, content = [] } = node;
  const parts = content.map(toText);
  switch (type) {
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return "\n";
    case "rule":
      return "---";
    case "doc":
      return parts.join("\n\n");
    case "paragraph":
    case "heading":
    case "codeBlock":
    case "taskItem":
    case "decisionItem":
      return parts.join("");
    case "bulletList":
      return parts.map((part) => `- ${part}`).join("\n");
    case "orderedList":
      return parts.map((part, index) => `${Number(attrs.order ?? 1) + index}. ${part}`).join("\n");
    case "emoji":
      return emojiText(attrs);
  }
  // Mentions, links and the like name themselves.
  const name = attrs.text ?? attrs.url ?? attrs.alt ?? "";
  return parts.length > 0 ? parts.join("\n") : String(name);
}

/** `null` when there is nothing in it. */
export function toDocument(text: string): AdfNode | null {
  return text.trim() ? fromLines(text) : null;
}

/** Clipboard text can contain only whitespace, even when a draft would be empty. */
export function fromLines(text: string): AdfNode {
  const paragraph = (text: string): AdfNode => {
    const content = text.split("\n").flatMap((line, index): AdfNode[] => [
      ...(index > 0 ? [{ type: "hardBreak" }] : []),
      // Jira does not accept empty text.
      ...(line ? [{ type: "text", text: line }] : []),
    ]);
    return content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
  };
  return { type: "doc", version: 1, content: text.split("\n\n").map(paragraph) };
}
