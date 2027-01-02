// What the editor can edit. Everything else stays in the document as a `kept` node or mark.
import {
  Fragment,
  Schema,
  Slice,
  type AttributeSpec,
  type DOMOutputSpec,
  type MarkSpec,
  type Attrs,
  type NodeSpec,
} from "prosemirror-model";
import { toText } from "../shared/plainText";
import type { AdfNode } from "../shared/RichText";
import { safeUrl } from "../shared/urls";

/** Attributes and marks of a block that Fettle only passes on. */
export interface Extra {
  attrs?: Record<string, unknown>;
  marks?: AdfNode["marks"];
}

const EXTRA = { extra: { default: null } };
/** Jira needs a number for each of these. An empty one is replaced, see `numbering`. */
const NUMBERED = { localId: { default: "" }, ...EXTRA };

/** `crypto.randomUUID` is missing on pages that do not count as secure. */
export const newId = () =>
  "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (digit) =>
    (+digit ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+digit / 4)))).toString(16),
  );

/** `account` is where it was copied. Other accounts do not know its attachments, for example. */
const newCopy = (account: string) => ({ account, values: new Map<string, unknown>() });

/**
 * What was copied in this window, by a name that no website can know. A pasted page could smuggle
 * in anything otherwise.
 */
const copies = { clipboard: newCopy(""), drag: newCopy("") };
const names = new WeakMap<object, string>();

function nameOf(value: object) {
  const name = names.get(value) ?? newId();
  names.set(value, name);
  return name;
}

/** Rendering also calls nameOf. Retain only the latest clipboard slice and the active drag. */
export function rememberCopy(slice: Slice, source: keyof typeof copies, account: string) {
  const copy = newCopy(account);
  copies[source] = copy;
  function remember(value: object | undefined) {
    if (value) copy.values.set(nameOf(value), value);
  }
  slice.content.descendants(({ attrs, marks }) => {
    remember(attrs.extra);
    remember(attrs.node);
    for (const mark of marks) remember(mark.attrs.attrs ?? mark.attrs.mark);
  });
  const { content, openStart, openEnd } = slice;
  const hide = ({ extra, localId, ...attrs }: Attrs) => {
    const named = extra && { copied: nameOf(extra) };
    // ProseMirror can also render the block, which then asks for the name.
    if (named) names.set(named, named.copied);
    const id = localId && { copied: newId() };
    if (id) copy.values.set(id.copied, localId);
    return { ...attrs, extra: named, localId: id };
  };
  const hidden = changeAround(content, hide, Math.min(openStart, openEnd) - 1);
  return new Slice(hidden, openStart, openEnd);
}

/**
 * Changes the blocks around a copied part. ProseMirror itself writes all of their attributes into
 * the HTML, so these must be names as well.
 */
function changeAround(content: Fragment, change: (attrs: Attrs) => Attrs, depth: number): Fragment {
  const [node, second] = content.content;
  if (depth <= 0 || !node || second) return content;
  const inside = changeAround(node.content, change, depth - 1);
  const { attrs, marks, type } = node;
  return Fragment.from(
    attrs.extra || attrs.localId ? type.create(change(attrs), inside, marks) : node.copy(inside),
  );
}

/** Gives the blocks around a pasted part their attributes back, if their names are known here. */
export function restoreAround({ content, openStart, openEnd }: Slice) {
  const known = (value: { copied?: string } | null | undefined, empty: unknown) =>
    value?.copied === undefined ? value : (valueOf(value.copied) ?? empty);
  const restore = ({ extra, localId, ...attrs }: Attrs) => ({
    ...attrs,
    extra: known(extra, null),
    localId: known(localId, ""),
  });
  return new Slice(changeAround(content, restore, openStart), openStart, openEnd);
}

/** Kept marks that mean the same on every site. */
const EVERYWHERE = ["subsup", "textColor", "backgroundColor"];

/** What is pasted for this account, without the names of what only another one knows. */
export function withoutOthers(html: string, account: string) {
  const others = Object.values(copies).filter((copy) => copy.account !== account);
  const isOther = (name: string) =>
    others.some(({ values }) => {
      const value = values.get(name);
      return value && !EVERYWHERE.includes((value as AdfNode).type);
    });
  return html.replace(/[\da-f-]{36}/g, (name) => (isOther(name) ? "" : name));
}

const valueOf = (name: string) => copies.clipboard.values.get(name) ?? copies.drag.values.get(name);

const readCopied = (attribute: string, key: string) => (element: HTMLElement) => {
  const value = valueOf(element.getAttribute(attribute) ?? "");
  return value ? { [key]: value } : false;
};

/** Lets a block keep its `extra` when it is cut and pasted. */
function withExtra({ toDOM, parseDOM, ...spec }: NodeSpec): NodeSpec {
  return {
    ...spec,
    toDOM(node) {
      const dom = toDOM!(node) as [string, ...unknown[]];
      const { extra } = node.attrs;
      if (!extra) return dom as DOMOutputSpec;
      const [tag, first, ...others] = dom;
      const hasAttributes = typeof first === "object" && !Array.isArray(first);
      const content = hasAttributes ? others : dom.slice(1);
      const attributes = { ...(hasAttributes && first), "data-extra": nameOf(extra) };
      return [tag, attributes, ...content] as unknown as DOMOutputSpec;
    },
    parseDOM: parseDOM!.map(({ attrs, getAttrs, ...rule }) => ({
      ...rule,
      getAttrs(element) {
        const known = getAttrs ? getAttrs(element) : attrs;
        return known !== false && { ...known, ...readCopied("data-extra", "extra")(element) };
      },
    })),
  };
}

const kept = (group: string, isInline: boolean): NodeSpec => ({
  inline: isInline,
  attrs: { node: {} },
  toDOM({ attrs }) {
    const name = { [`data-${group}`]: nameOf(attrs.node as AdfNode) };
    // Other programs and accounts show this when it is pasted there.
    const text = group === "picture" ? group : toText(attrs.node as AdfNode);
    if (isInline) return ["span", name, text];
    const lines = text.split("\n").filter((line) => line.trim());
    // Pasting nothing would only remove what is selected there.
    if (lines.length === 0) lines.push("Content from Jira");
    return ["div", name, ...lines.map((line) => ["p", line])];
  },
  parseDOM: [{ tag: `[data-${group}]`, getAttrs: readCopied(`data-${group}`, "node") }],
});

const numberOrNothing: AttributeSpec = { default: null, validate: "number|null" };

/** What Jira allows inside of quotes and lists. */
const nodes: Record<string, NodeSpec> = {
  doc: {
    content:
      "(paragraph | heading | list | taskList | blockquote | codeBlock | rule | picture | keptTop | keptNested)+",
    /** Everything about the document except for its content. */
    attrs: { rest: { default: { type: "doc", version: 1 } } },
  },
  paragraph: {
    content: "inline*",
    attrs: EXTRA,
    toDOM: () => ["p", 0],
    parseDOM: [{ tag: "p" }],
  },
  heading: {
    content: "inline*",
    attrs: {
      level: {
        default: 1,
        validate(level) {
          if (![1, 2, 3, 4, 5, 6].includes(level as number)) throw new RangeError("No such level");
        },
      },
      ...EXTRA,
    },
    defining: true,
    toDOM: (node) => [`h${node.attrs.level}`, 0],
    parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, attrs: { level } })),
  },
  bulletList: {
    group: "list",
    content: "listItem+",
    attrs: EXTRA,
    toDOM: () => ["ul", 0],
    parseDOM: [{ tag: "ul" }],
  },
  orderedList: {
    group: "list",
    content: "listItem+",
    attrs: { order: numberOrNothing, ...EXTRA },
    toDOM: ({ attrs }) => ["ol", attrs.order === null ? {} : { start: attrs.order }, 0],
    parseDOM: [
      {
        tag: "ol",
        getAttrs: (element) => ({
          order: element.hasAttribute("start") ? (element as HTMLOListElement).start : null,
        }),
      },
    ],
  },
  listItem: {
    content: "(paragraph | list | taskList | codeBlock | picture | keptNested)+",
    attrs: EXTRA,
    defining: true,
    toDOM: () => ["li", 0],
    parseDOM: [{ tag: "li" }],
  },
  taskList: {
    content: "(taskItem | taskList | keptNested)+",
    attrs: NUMBERED,
    toDOM: () => ["ul", { class: "tasks", "data-tasks": "" }, 0],
    // The second one comes from Jira.
    parseDOM: [
      { tag: "ul[data-tasks]", priority: 60 },
      { tag: "[data-task-list-local-id]", priority: 60 },
    ],
  },
  taskItem: {
    content: "inline*",
    attrs: { state: { default: "TODO" }, ...NUMBERED },
    defining: true,
    toDOM: ({ attrs }) => ["li", { "data-task-state": attrs.state }, 0],
    parseDOM: [
      {
        tag: "[data-task-state]",
        priority: 60,
        getAttrs: (element) => ({ state: element.dataset.taskState === "DONE" ? "DONE" : "TODO" }),
      },
    ],
  },
  blockquote: {
    content: "(paragraph | list | codeBlock | picture | keptNested)+",
    attrs: EXTRA,
    defining: true,
    toDOM: () => ["blockquote", 0],
    parseDOM: [{ tag: "blockquote" }],
  },
  codeBlock: {
    content: "text*",
    marks: "",
    code: true,
    attrs: { language: { default: null }, ...EXTRA },
    defining: true,
    toDOM: ({ attrs }) => {
      const { language } = attrs;
      return ["pre", ["code", language ? { class: `language-${language}` } : {}, 0]];
    },
    parseDOM: [
      {
        tag: "pre",
        preserveWhitespace: "full",
        getAttrs: (element) => {
          const classes = [element.className, element.querySelector("code")?.className].join(" ");
          return { language: /(?:^|\s)language-([\w+#-]+)(?=\s|$)/.exec(classes)?.[1] ?? null };
        },
      },
    ],
  },
  rule: { attrs: EXTRA, toDOM: () => ["hr"], parseDOM: [{ tag: "hr" }] },
  /** Only allowed where it was, because Jira would refuse a table in a list, for example. */
  keptTop: kept("keptTop", false),
  keptNested: kept("keptNested", false),
  /** What the user has added here. Unlike a kept one, it is allowed wherever Jira allows pictures. */
  picture: kept("picture", false),
  text: { group: "inline" },
  hardBreak: {
    group: "inline",
    inline: true,
    selectable: false,
    linebreakReplacement: true,
    attrs: EXTRA,
    leafText: () => "\n",
    toDOM: () => ["br"],
    parseDOM: [{ tag: "br" }],
  },
  mention: {
    group: "inline",
    inline: true,
    attrs: { id: { validate: "string" }, text: { default: null }, ...EXTRA },
    leafText: ({ attrs }) => attrs.text ?? "@unknown",
    toDOM: ({ attrs }) => [
      "span",
      { class: "mention", "data-mention-id": attrs.id },
      attrs.text ?? "@unknown",
    ],
    parseDOM: [
      {
        tag: "span[data-mention-id]",
        getAttrs: (element) => ({ id: element.dataset.mentionId, text: element.textContent }),
      },
    ],
  },
  keptInline: { ...kept("keptInline", true), group: "inline" },
};

const isBold = (value: string) => /^(bold(er)?|[5-9]\d{2,})$/.test(value) && null;

const marks: Record<string, MarkSpec> = {
  link: {
    /** `attrs` is what Jira has, with at least `href`. */
    attrs: { attrs: {} },
    inclusive: false,
    toDOM: ({ attrs }) => {
      const { href } = attrs.attrs as { href: string };
      const copied = { "data-link": nameOf(attrs.attrs) };
      return ["a", { href: safeUrl(href), title: href, ...copied }, 0];
    },
    parseDOM: [
      { tag: "a[data-link]", priority: 60, getAttrs: readCopied("data-link", "attrs") },
      {
        tag: "a[href]",
        getAttrs: (element) => {
          const href = safeUrl(element.getAttribute("href")!);
          return href ? { attrs: { href } } : false;
        },
      },
    ],
  },
  strong: {
    toDOM: () => ["strong", 0],
    parseDOM: [
      { tag: "strong" },
      // Google Docs puts everything into one of these.
      { tag: "b", getAttrs: (element) => element.style.fontWeight !== "normal" && null },
      { style: "font-weight", getAttrs: isBold },
    ],
  },
  em: {
    toDOM: () => ["em", 0],
    parseDOM: [{ tag: "em" }, { tag: "i" }, { style: "font-style=italic" }],
  },
  underline: {
    toDOM: () => ["u", 0],
    parseDOM: [{ tag: "u" }, { style: "text-decoration=underline" }],
  },
  strike: {
    toDOM: () => ["s", 0],
    parseDOM: [
      { tag: "s" },
      { tag: "del" },
      { tag: "strike" },
      { style: "text-decoration=line-through" },
    ],
  },
  /** Colors and whatever else Jira knows. The text in it can be edited. */
  kept: {
    attrs: { mark: {} },
    // Several of them can be on the same text.
    excludes: "",
    toDOM: ({ attrs }) => {
      const { type, attrs: { type: position } = {} } = attrs.mark as {
        type: string;
        attrs?: { type?: string };
      };
      const tag = type !== "subsup" ? "span" : position === "sub" ? "sub" : "sup";
      return [tag, { "data-kept-mark": nameOf(attrs.mark) }, 0];
    },
    parseDOM: [{ tag: "[data-kept-mark]", getAttrs: readCopied("data-kept-mark", "mark") }],
  },
  /** Jira allows only links on top of it. */
  code: {
    excludes: "code strong em underline strike kept",
    code: true,
    toDOM: () => ["code", 0],
    parseDOM: [{ tag: "code" }, { tag: "tt" }],
  },
};

const withExtras = Object.entries(nodes).map(([name, spec]) => [
  name,
  spec.attrs && "extra" in spec.attrs ? withExtra(spec) : spec,
]);

export const schema = new Schema({ nodes: Object.fromEntries(withExtras), marks });
