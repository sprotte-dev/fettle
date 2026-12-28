// Turns descriptions into plain text and back. `document` in change.rs does the same for comments.
import type { AdfNode } from "./RichText";

/** An empty line separates paragraphs. Everything except for text and line breaks gets lost. */
export const toText = (document: AdfNode | null) =>
  (document?.content ?? [])
    .map(({ content = [] }) =>
      content.map(({ type, text = "" }) => (type === "hardBreak" ? "\n" : text)).join(""),
    )
    .join("\n\n");

/** `null` when there is nothing in it. */
export const toDocument = (text: string) => (text.trim() ? build(text) : null);

function build(text: string): AdfNode {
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

/** Whether the document stays the same on its way to text and back, so that nothing gets lost. */
export const isPlain = (document: AdfNode | null) =>
  !document?.content?.length || essence(document) === essence(build(toText(document)));

/** Two documents with the same essence mean the same. */
const essence = (node: AdfNode) =>
  JSON.stringify(node, (key, value: unknown) => {
    // Editors number the paragraphs, which nobody sees.
    if (key === "version" || key === "localId") return undefined;
    if (typeof value !== "object" || value === null) return value;
    if (Array.isArray(value)) return key !== "" && value.length === 0 ? undefined : value;
    const entries = Object.entries(value).filter(([key]) => key !== "localId");
    return entries.length === 0 ? undefined : Object.fromEntries(entries.sort());
  });
