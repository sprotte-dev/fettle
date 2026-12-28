// Compares and shortens documents. The rest of the editor is loaded later, this is always there.
import type { AdfNode } from "../shared/RichText";

/** Whether nothing gets lost when one of them replaces the other. */
export function isSame(a: AdfNode | null, b: AdfNode | null) {
  if (a === b) return true;
  const [before, after] = [solid(a), solid(b)];
  const { content: old = [] } = before ?? {};
  const { content = [] } = after ?? {};
  if (old.length !== content.length || old.some(({ type }) => type === "text")) {
    return meaning(before) === meaning(after);
  }
  // Typing leaves most blocks untouched, and comparing all of them takes too long for that.
  const changed = (nodes: AdfNode[]) => nodes.filter((_, index) => old[index] !== content[index]);
  return (
    meaning(before && { ...before, content: changed(old) }) ===
    meaning(after && { ...after, content: changed(content) })
  );
}

/** Whether there is nothing but empty paragraphs. */
export const isBlank = (document: AdfNode | null) => (document?.content ?? []).every(isBlankLine);

const solid = (node: AdfNode | null) => (node?.type === "doc" && isBlank(node) ? null : node);

const isBlankLine = ({ type, text, content = [] }: AdfNode) =>
  type === "paragraph" &&
  text === undefined &&
  content.every(({ type, text }) => type === "text" && !text?.trim());

/** Leaves out empty paragraphs at both ends. `null` when nothing else is there. */
export function trim(document: AdfNode | null): AdfNode | null {
  if (!document || isBlank(document)) return null;
  const content = document.content!;
  const isFilled = (node: AdfNode) => !isBlankLine(node);
  const start = content.findIndex(isFilled);
  const end = content.length - [...content].reverse().findIndex(isFilled);
  return end - start === content.length
    ? document
    : { ...document, content: content.slice(start, end) };
}

/** What the user has added behind `start`, or all of it when it does not begin like that. */
export function after(start: AdfNode | null, document: AdfNode | null) {
  if (!start || !document) return document;
  const rest = isSame(start, document) ? null : (cut(start, document) ?? document);
  return isBlank(rest) ? null : rest;
}

/** `undefined` when the node does not begin with `start`. */
function cut(start: AdfNode, node: AdfNode): AdfNode | undefined {
  const outside = (node: AdfNode) => meaning({ ...node, text: undefined, content: undefined });
  if (outside(start) !== outside(node)) return;
  if (node.type === "text") {
    const { text = "" } = start;
    return node.text?.startsWith(text)
      ? { ...node, text: node.text.slice(text.length) }
      : undefined;
  }
  const { content: before = [] } = start;
  const { content = [] } = node;
  if (before.length === 0) return node;
  const last = before.length - 1;
  if (content.length < before.length) return;
  if (!before.slice(0, last).every((child, index) => isSame(child, content[index]))) return;
  const rest = content.slice(before.length);
  if (!isSame(before[last], content[last])) {
    const opened = cut(before[last], content[last]);
    if (!opened) return;
    if (opened.type !== "text" || opened.text) rest.unshift(opened);
  }
  return { ...node, content: rest };
}

/** The same for every way to write the same node: other order, empty lists, text in pieces. */
const meaning = (node: AdfNode | null) => JSON.stringify(node && normal(node));

function normal({ attrs, marks, content, ...rest }: AdfNode): unknown {
  const marksInOrder = marks?.map((mark) => JSON.stringify(sorted(mark))).sort();
  return {
    ...(sorted(rest) as object),
    attrs: attrs && Object.keys(attrs).length > 0 ? sorted(attrs) : undefined,
    marks: marksInOrder?.length ? marksInOrder : undefined,
    content: content?.length ? joinTexts(content).map(normal) : undefined,
  };
}

function joinTexts(nodes: AdfNode[]) {
  const joined: AdfNode[] = [];
  for (const node of nodes) {
    const last = joined[joined.length - 1];
    const style = ({ marks, ...node }: AdfNode) =>
      JSON.stringify(normal({ ...node, marks, text: undefined }));
    if (node.type !== "text" || typeof node.text !== "string") joined.push(node);
    else if (last?.type === "text" && style(last) === style(node)) {
      joined[joined.length - 1] = { ...last, text: `${last.text}${node.text}` };
    } else if (node.text) joined.push(node);
  }
  return joined;
}

function sorted(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(sorted);
  const entries = Object.entries(value).map(([key, value]) => [key, sorted(value)] as const);
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
}
