// What turns into formatting while the user types, like in Markdown.
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import type { MarkType } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import { around, follow, makeCode, makeTasks, toggleTasks } from "./commands";
import { safeUrl, schema } from "./schema";

const { blockquote, bulletList, heading, listItem, orderedList, paragraph, rule } =
  schema.nodes;
const { code, em, link, strike, strong } = schema.marks;

/**
 * Formats the first group of the pattern and removes the `marker` characters on each side of it.
 * The last one was only just typed, so it is not in the document yet.
 */
const inside = (pattern: RegExp, marker: number, type: MarkType) =>
  new InputRule(
    pattern,
    (state, [whole, text], start, end) => {
      const { parent, parentOffset } = state.doc.resolve(start);
      const isInCode = parent.textBetween(0, parentOffset).split("`").length % 2 === 0;
      if (isInCode && type !== code) return null;
      const from = start + whole.length - text.length - 2 * marker;
      const tr = state.tr.delete(from + marker + text.length, end).delete(from, from + marker);
      return tr.addMark(from, from + text.length, type.create()).removeStoredMark(type);
    },
    { inCodeMark: false },
  );

/** Only for a paragraph that contains nothing else. Jira allows such lines only at the top. */
const lineRule = new InputRule(/^(?:---|\*\*\*|___)$/, (state, _, start) => {
  const { $from } = state.selection;
  const isAlone = $from.parentOffset === $from.parent.content.size;
  if ($from.parent.type !== paragraph || $from.depth !== 1 || !isAlone) return null;
  const tr = state.tr.replaceWith(start - 1, $from.after(), [rule.create(), paragraph.create()]);
  return tr.setSelection(TextSelection.create(tr.doc, start + 1));
});

const codeRule = new InputRule(/^```([\w+#-]*)\s$/, (state, [, language], start, end) =>
  follow(state.tr.delete(start, end), makeCode(language || null)),
);

const taskRule = new InputRule(/^\[([ xX]?)\]\s$/, (state, match, start, end) => {
  const command = around(state.selection, listItem)
    ? toggleTasks
    : makeTasks(match[1].trim() ? "DONE" : "TODO");
  return follow(state.tr.delete(start, end), command);
});

const linkRule = new InputRule(
  /\[([^[\]]+)\]\(([^\s()]+)\)$/,
  (state, [, text, url], start, end) => {
    const href = safeUrl(url);
    if (!href) return null;
    const tr = state.tr.delete(start + 1 + text.length, end).delete(start, start + 1);
    const mark = link.create({ attrs: { href } });
    return tr.addMark(start, start + text.length, mark).removeStoredMark(link);
  },
  { inCodeMark: false },
);

export const typing = inputRules({
  rules: [
    textblockTypeInputRule(/^(#{1,6})\s$/, heading, ([, marks]) => ({ level: marks.length })),
    codeRule,
    wrappingInputRule(/^\s*[-*+]\s$/, bulletList),
    wrappingInputRule(
      /^(\d+)\.\s$/,
      orderedList,
      ([, number]) => ({ order: +number === 1 ? null : +number }),
      ([, number], list) => list.childCount + (list.attrs.order ?? 1) === +number,
    ),
    wrappingInputRule(/^\s*>\s$/, blockquote),
    taskRule,
    lineRule,
    inside(/(?:^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, 2, strong),
    inside(/(?:^|[\s(])__([^_\s](?:[^_]*[^_\s])?)__$/, 2, strong),
    inside(/(?:^|[^*])\*([^*\s](?:[^*]*[^*\s])?)\*$/, 1, em),
    inside(/(?:^|[\s(])_([^_\s](?:[^_]*[^_\s])?)_$/, 1, em),
    inside(/~~([^~\s](?:[^~]*[^~\s])?)~~$/, 2, strike),
    inside(/(?:^|[^`])`([^`\s](?:[^`]*[^`\s])?)`$/, 1, code),
    linkRule,
  ],
});
