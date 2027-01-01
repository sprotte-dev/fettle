// Turns Jira's documents into those of the editor and back, without losing anything. What the
// editor does not know becomes a `kept` node, which contains the original. What the user has not
// touched is given back as the very same object.
import { Fragment, type Mark, type Node as EditorNode, type NodeType } from "prosemirror-model";
import type { AdfNode } from "../shared/RichText";
import { isBlank, isSame } from "./document";
import { PLACEHOLDER } from "./pictures";
import { schema, type Extra } from "./schema";

type AdfMark = NonNullable<AdfNode["marks"]>[number];

/** The attributes that the editor understands. All others are passed on. */
const ATTRIBUTES: Record<string, string[]> = {
  paragraph: [],
  heading: ["level"],
  bulletList: [],
  orderedList: ["order"],
  listItem: [],
  taskList: ["localId"],
  taskItem: ["localId", "state"],
  blockquote: [],
  codeBlock: ["language"],
  rule: [],
  hardBreak: [],
  mention: ["id", "text"],
};
const SIMPLE_MARKS = ["strong", "em", "underline", "strike", "code"];
const NODE_PARTS = ["type", "attrs", "marks", "content", "text"];

const { keptTop, keptNested, keptInline, paragraph, picture } = schema.nodes;

/** What a node was made from. The nodes of the editor never change, they only get replaced. */
const origins = new WeakMap<EditorNode, AdfNode>();

/**
 * The document for the editor. `undefined` when it would not come back as it was, so that it must
 * not be edited.
 */
export function open(document: AdfNode | null): EditorNode | undefined {
  if (!document) return schema.node("doc", null, paragraph.create());
  try {
    const { content, ...rest } = document;
    if (rest.type !== "doc") return;
    const blocks = (content ?? []).map((node) => read(node, schema.nodes.doc));
    const doc = schema.node("doc", { rest }, blocks.length > 0 ? blocks : paragraph.create());
    doc.check();
    if (!isSame(build(doc, true), document)) return;
    origins.set(doc, document);
    return doc;
  } catch {
    return;
  }
}

/** The document for Jira, or `null` when it is empty. */
export function write(doc: EditorNode) {
  const document = give(doc, true);
  return isBlank(document) ? null : document;
}

/** For copying a part of the document as plain text. */
export const writePart = (part: Fragment): AdfNode => ({
  type: "doc",
  content: part.content.map((node) => give(node)),
});

/** Every node is taken back to where it came from before the editor may have it. */
function read(node: AdfNode, parent: NodeType) {
  const isTop = parent === schema.nodes.doc;
  if (node.type === PLACEHOLDER && !parent.inlineContent) return picture.create({ node });
  try {
    const made = make(node);
    made.check();
    if (parent.validContent(Fragment.from(made)) && isSame(build(made, isTop), node)) {
      origins.set(made, node);
      return made;
    }
  } catch {
    // The editor cannot have such a node.
  }
  const kept = isTop ? keptTop : parent.inlineContent ? keptInline : keptNested;
  return kept.create({ node });
}

function make(node: AdfNode): EditorNode {
  const { type, text, attrs = {}, marks = [], content = [] } = node;
  if (Object.keys(node).some((part) => !NODE_PARTS.includes(part))) throw new Error("Unknown part");
  if (type === "text") return schema.text(text!, marks.map(readMark));

  const known = ATTRIBUTES[type];
  if (!known || text !== undefined) throw new Error("Unknown type");
  const own = Object.fromEntries(known.map((name) => [name, attrs[name] ?? null]));
  const others = Object.entries(attrs).filter(([name]) => !known.includes(name));
  const extra: Extra = {
    ...(others.length > 0 && { attrs: Object.fromEntries(others) }),
    ...(marks.length > 0 && { marks }),
  };
  const editorType = schema.nodes[type];
  return editorType.create(
    { ...own, extra: Object.keys(extra).length > 0 ? extra : null },
    content.filter((child) => child.text !== "").map((child) => read(child, editorType)),
  );
}

function readMark(mark: AdfMark): Mark {
  const { type, attrs = {} } = mark;
  if (type === "link" && typeof attrs.href === "string") return schema.mark("link", { attrs });
  const isSimple = SIMPLE_MARKS.includes(type) && Object.keys(attrs).length === 0;
  return isSimple ? schema.mark(type) : schema.mark("kept", { mark });
}

function give(node: EditorNode, isTop = false) {
  const origin = origins.get(node);
  // It can have moved into a list or a quote, where `build` leaves out what Jira refuses.
  const mustChange = !isTop && node.isBlock && origin?.marks;
  return origin && !mustChange ? origin : build(node, isTop);
}

/** `isTop` is for the document and what is directly in it. */
function build(node: EditorNode, isTop: boolean): AdfNode {
  const { type, attrs, marks } = node;
  if (type === picture || type.name.startsWith("kept")) return attrs.node;
  if (node.isText) {
    return {
      type: "text",
      text: node.text,
      ...(marks.length > 0 && { marks: marks.map(writeMark) }),
    };
  }
  const isDocument = type.name === "doc";
  const content = node.content.content.map((child) => give(child, isDocument));
  if (isDocument) return { ...attrs.rest, content };

  const extra: Extra = attrs.extra ?? {};
  const known = ATTRIBUTES[type.name].filter((name) => attrs[name] !== null);
  const ownAttrs = {
    ...Object.fromEntries(known.map((name) => [name, attrs[name]])),
    ...extra.attrs,
  };
  return {
    type: type.name,
    ...(Object.keys(ownAttrs).length > 0 && { attrs: ownAttrs }),
    ...(content.length > 0 && { content }),
    // Jira refuses alignment and the like inside of lists and quotes.
    ...(extra.marks && (isTop || !type.isBlock) && { marks: extra.marks }),
  };
}

function writeMark({ type, attrs }: Mark): AdfMark {
  if (type.name === "kept") return attrs.mark;
  return type.name === "link" ? { type: "link", attrs: attrs.attrs } : { type: type.name };
}
