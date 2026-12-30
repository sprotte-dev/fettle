import {
  autoJoin,
  chainCommands,
  exitCode,
  lift,
  newlineInCode,
  setBlockType,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import { undoInputRule } from "prosemirror-inputrules";
import type { Mark, MarkType, Node as EditorNode, NodeType } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import {
  EditorState,
  Plugin,
  Selection,
  TextSelection,
  type Command,
  type Transaction,
} from "prosemirror-state";
import { liftTarget } from "prosemirror-transform";
import { safeUrl } from "../shared/urls";
import { newId, schema, type Extra } from "./schema";

const {
  blockquote,
  bulletList,
  codeBlock,
  hardBreak,
  heading,
  listItem,
  orderedList,
  paragraph,
  taskItem,
  taskList,
} = schema.nodes;
const { code, em, link, strike, strong, underline } = schema.marks;
const LISTS = [bulletList, orderedList, taskList];

/** The closest node of one of these types around the start of the selection. */
export function around({ $from }: Selection, ...types: NodeType[]) {
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (types.includes(node.type)) return { node, pos: $from.before(depth) };
  }
}

/** Runs another command on top, so that both are one step for undo. */
export function follow(tr: Transaction, command: Command) {
  let isDone = false;
  command(EditorState.create({ doc: tr.doc, selection: tr.selection }), (more) => {
    for (const step of more.steps) tr.step(step);
    tr.setSelection(Selection.fromJSON(tr.doc, more.selection.toJSON()));
    isDone = true;
  });
  return isDone ? tr : null;
}

const inOrder =
  (first: Command, second: Command): Command =>
  (state, dispatch) => {
    let both: Transaction | null = null;
    first(state, (tr) => {
      both = follow(tr, second);
    });
    if (!both) return false;
    dispatch?.(both);
    return true;
  };

/** Lists and quotes cannot contain headings or code, so these become plain first. */
const withParagraphs = (command: Command) =>
  chainCommands(command, inOrder(setBlockType(paragraph), command));

/** Turns the selected tasks into paragraphs, or moves nested ones one level up. */
const leaveTasks: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (node) => node.type === taskList);
  if (!range) return false;
  if ($from.node(range.depth - 1).type === taskList) {
    const target = liftTarget(range);
    if (target === null) return false;
    dispatch?.(state.tr.lift(range, target));
    return true;
  }
  const { parent: list, startIndex, endIndex, depth } = range;
  const before = list.content.content.slice(0, startIndex);
  const selected = list.content.content.slice(startIndex, endIndex);
  const behind = list.content.content.slice(endIndex);
  const blocks = [
    ...(before.length > 0 ? [list.type.create(list.attrs, before)] : []),
    ...selected.map((node) =>
      node.type === taskItem ? paragraph.create(null, node.content) : node,
    ),
    ...(behind.length > 0 ? [list.type.create(null, behind)] : []),
  ];
  const tr = state.tr.replaceWith($from.before(depth), $from.after(depth), blocks);
  // The list around the text is gone, or another one ends in front of it.
  const shift = before.length > 0 ? 1 : -1;
  tr.setSelection(TextSelection.create(tr.doc, $from.pos + shift, $to.pos + shift));
  dispatch?.(tr.scrollIntoView());
  return true;
};

/** Turns the selected paragraphs into tasks. */
const wrapTasks = (state: string): Command =>
  autoJoin(
    ({ selection: { $from, $to }, tr }, dispatch) => {
      const range = $from.blockRange($to);
      if (!range?.parent.canReplaceWith(range.startIndex, range.endIndex, taskList)) return false;
      const lines = range.parent.content.content.slice(range.startIndex, range.endIndex);
      if (!lines.every(({ type }) => type === paragraph || type === heading)) return false;
      const items = lines.map(({ content }) => taskItem.create({ state }, content));
      tr.replaceWith(range.start, range.end, taskList.create(null, items));
      // Lifting a middle item also copies the old list's ID. A later fix would clear Backspace undo.
      normalizeIds(tr);
      tr.setSelection(TextSelection.create(tr.doc, $from.pos + 1, $to.pos + 1));
      dispatch?.(tr.scrollIntoView());
      return true;
    },
    ["taskList"],
  );

export const makeTasks =
  (taskState = "TODO"): Command =>
  (state, dispatch) => {
    if (around(state.selection, taskItem, listItem)?.node.type === listItem) {
      return inOrder(liftListItem(listItem), makeTasks(taskState))(state, dispatch);
    }
    return wrapTasks(taskState)(state, dispatch);
  };

export const toggleTasks: Command = (state, dispatch) =>
  around(state.selection, taskItem) ? leaveTasks(state, dispatch) : makeTasks()(state, dispatch);

const sinkTasks: Command = autoJoin(
  (state, dispatch) => {
    const { $from, $to } = state.selection;
    const range = $from.blockRange($to, (node) => node.type === taskList);
    if (!range || range.startIndex === 0) return false;
    dispatch?.(state.tr.wrap(range, [{ type: taskList }]).scrollIntoView());
    return true;
  },
  ["taskList"],
);

const toggleList =
  (type: NodeType): Command =>
  (state, dispatch) => {
    const list = around(state.selection, ...LISTS);
    if (!list) return withParagraphs(wrapInList(type))(state, dispatch);
    if (list.node.type === taskList) return inOrder(leaveTasks, toggleList(type))(state, dispatch);
    if (list.node.type === type) return liftListItem(listItem)(state, dispatch);
    dispatch?.(state.tr.setNodeMarkup(list.pos, type));
    return true;
  };

const toggleQuote: Command = (state, dispatch) =>
  around(state.selection, blockquote)
    ? lift(state, dispatch)
    : withParagraphs(wrapIn(blockquote))(state, dispatch);

const toggleBlock =
  (type: NodeType, attrs?: { level: number }): Command =>
  (state, dispatch) => {
    const { parent } = state.selection.$from;
    if (parent.type === type && parent.attrs.level === attrs?.level) {
      return setBlockType(paragraph)(state, dispatch);
    }
    return setBlockType(type, attrs)(state, dispatch);
  };

/** Code contains only text, so mentions and the like would disappear. */
function hasParts({ doc, selection: { $from, $to } }: EditorState) {
  let hasParts = false;
  doc.nodesBetween($from.start(), $to.end(), (node) => {
    hasParts ||= node.isInline && !node.isText && node.type !== hardBreak;
  });
  return hasParts;
}

export const makeCode =
  (language: string | null = null): Command =>
  (state, dispatch) =>
    !hasParts(state) && setBlockType(codeBlock, { language })(state, dispatch);

const toggleCode: Command = (state, dispatch) =>
  (state.selection.$from.parent.type === codeBlock ? setBlockType(paragraph) : makeCode())(
    state,
    dispatch,
  );

/** Only text carries editor marks back to Jira. Inline atoms keep their original marks. */
export function linkText(tr: Transaction, from: number, to: number, mark: Mark) {
  let hasText = false;
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return;
    hasText = true;
    tr.addMark(Math.max(from, pos), Math.min(to, pos + node.nodeSize), mark);
  });
  return hasText;
}

/** Adds the link to the selected text, or changes the one at the cursor. `null` removes it. */
export const setLink =
  (url: string | null): Command =>
  (state, dispatch) => {
    const { from, to } = linkAt(state) ?? state.selection;
    const tr = state.tr.removeMark(from, to, link);
    if (url) {
      if (from === to) tr.insertText(url, from);
      linkText(
        tr,
        from,
        from === to ? from + url.length : to,
        link.create({ attrs: { href: url } }),
      );
    }
    if (!tr.docChanged) return false;
    dispatch?.(tr);
    return true;
  };

/** The link that contains the whole selection. */
export function linkAt({ selection: { $from, $to } }: EditorState) {
  if (!$from.sameParent($to) || !$from.parent.inlineContent) return;
  const found = linksIn($from.parent).find(
    ({ from, to }) => from <= $from.parentOffset && $to.parentOffset <= to,
  );
  const start = $from.start();
  return found && { ...found, from: start + found.from, to: start + found.to };
}

/** The links of a paragraph, with positions in it. Bold words split one into several nodes. */
function linksIn(parent: EditorNode) {
  const links: { from: number; to: number; href: string; text: string }[] = [];
  parent.forEach((node, from) => {
    const mark = link.isInSet(node.marks);
    if (!mark) return;
    const { href } = mark.attrs.attrs as { href: string };
    const to = from + node.nodeSize;
    const text = node.text ?? "";
    const last = links[links.length - 1];
    if (last?.to === from && last.href === href)
      Object.assign(last, { to, text: last.text + text });
    else links.push({ from, to, href, text });
  });
  return links;
}

/** What ends the sentence is not part of the address, unlike a bracket that opens in it. */
function withoutPunctuation(address: string): string {
  let extra = 0;
  for (const char of address) {
    if (char === ")") extra++;
    if (char === "(") extra--;
  }
  let end = address.length;
  while (end > 0) {
    const char = address[end - 1];
    if (char === ")" && extra > 0) extra--;
    else if (!/[.,;:!?'"]/.test(char)) break;
    end--;
  }
  return address.slice(0, end);
}

/** Blur and send leave the text after the cursor attached to the address. */
export const linkAddress: Command = (state, dispatch) => {
  if (/^\S/.test(state.selection.$from.nodeAfter?.text ?? "")) return false;
  return linkBeforeBreak(state, dispatch);
};

/** A space or Enter will separate the address from any text after it. */
export const linkBeforeBreak: Command = ({ selection: { $from, empty }, tr }, dispatch) => {
  if (!empty || $from.parent.type.spec.code || !$from.parent.isTextblock) return false;
  const text = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
  const end = /(?:^|[\s(\ufffc])(https?:\/\/[^\s\ufffc]+)$/.exec(text)?.[1];
  const address = end && withoutPunctuation(end);
  const href = address && safeUrl(address);
  if (!href) return false;
  const from = $from.start() + text.lastIndexOf(address);
  const to = from + address.length;
  if ($from.doc.rangeHasMark(from, to, code)) return false;
  const start = from - $from.start();
  const known = linksIn($from.parent).find(({ to }) => to > start);
  // A pause while typing can have made a link of the first half.
  const isHalf = known?.from === start && known.href !== href && known.href === safeUrl(known.text);
  if (known && known.from < $from.parentOffset && !isHalf) return false;
  dispatch?.(tr.addMark(from, to, link.create({ attrs: { href } })));
  return true;
};

export interface Format {
  name: string;
  /** Like in `actions.ts`. Where Jira's own editor has one, it is the same. */
  key?: string;
  command: Command;
  isActive: (state: EditorState) => boolean;
}

const mark = (name: string, type: MarkType, key: string): Format => ({
  name,
  key,
  command: toggleMark(type),
  isActive: ({ selection, storedMarks, doc }) => {
    const { empty, $from, from, to } = selection;
    return empty
      ? type.isInSet(storedMarks ?? $from.marks()) !== undefined
      : doc.rangeHasMark(from, to, type);
  },
});

/** The innermost list decides which one is active. */
const block = (name: string, type: NodeType, command: Command, key?: string): Format => ({
  name,
  key,
  command,
  isActive: ({ selection }) => around(selection, ...LISTS, type)?.node.type === type,
});

export const FORMATS = {
  strong: mark("Bold", strong, "mod+b"),
  em: mark("Italic", em, "mod+i"),
  underline: mark("Underline", underline, "mod+u"),
  strike: mark("Strikethrough", strike, "mod+shift+s"),
  code: mark("Code", code, "mod+shift+m"),
  heading: block("Heading", heading, toggleBlock(heading, { level: 2 })),
  bulletList: block("Bullet list", bulletList, toggleList(bulletList), "mod+shift+8"),
  orderedList: block("Numbered list", orderedList, toggleList(orderedList), "mod+shift+7"),
  taskList: block("Task list", taskList, toggleTasks, "mod+shift+6"),
  blockquote: block("Quote", blockquote, toggleQuote, "mod+shift+9"),
  codeBlock: block("Code block", codeBlock, toggleCode),
} satisfies Record<string, Format>;

const backspace: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset > 0) return false;
  const { type } = $from.parent;
  if (type === taskItem) return leaveTasks(state, dispatch);
  if (type === heading || type === codeBlock) return setBlockType(paragraph)(state, dispatch);
  const isFirstInItem =
    $from.depth > 1 && $from.node(-1).type === listItem && $from.index(-1) === 0;
  return isFirstInItem && liftListItem(listItem)(state, dispatch);
};

/** Three backticks and a language start a code block. */
const openCode: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const fence = /^```([\w+#-]*)$/.exec($from.parent.textContent);
  if (!fence || !empty || $from.parent.type !== paragraph || hasParts(state)) return false;
  const tr = follow(state.tr.delete($from.start(), $from.end()), makeCode(fence[1] || null));
  if (!tr) return false;
  dispatch?.(tr);
  return true;
};

/** The third Enter in a row at the end of a code block leaves it. */
const closeCode: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const { parent, parentOffset, pos } = $from;
  const isEnd = parentOffset === parent.content.size && parent.textContent.endsWith("\n\n");
  if (!empty || parent.type !== codeBlock || !isEnd) return false;
  const tr = follow(state.tr.delete(pos - 2, pos), exitCode);
  if (!tr) return false;
  dispatch?.(tr.scrollIntoView());
  return true;
};

/** Nothing else leads out of a code block at the end. */
const leaveCode: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const isEnd = empty && $from.pos === state.doc.content.size - 1;
  return isEnd && $from.parent.type === codeBlock && exitCode(state, dispatch);
};

const breakLine: Command = (state, dispatch) => {
  if (!state.selection.$from.parent.inlineContent) return false;
  dispatch?.(state.tr.replaceSelectionWith(hardBreak.create()).scrollIntoView());
  return true;
};

const insertTab: Command = (state, dispatch) => {
  if (state.selection.$from.parent.type !== codeBlock) return false;
  dispatch?.(state.tr.insertText("\t").scrollIntoView());
  return true;
};

/** Tab would leave the text otherwise, which nobody expects in a list. */
const stayInList: Command = ({ selection }) => around(selection, listItem, taskItem) !== undefined;

const formatKeys = Object.values<Format>(FORMATS).flatMap(({ key, command }) => {
  if (!key) return [];
  const name = key.replace(/\+/g, "-");
  // Cmd+B must not close the sidebar only because code cannot be bold.
  const run: Command = (state, dispatch) => {
    command(state, dispatch);
    return true;
  };
  return [[name, run] as const];
});

export const KEYS: Record<string, Command> = {
  "Mod-z": undo,
  "Shift-Mod-z": redo,
  Enter: chainCommands(
    openCode,
    closeCode,
    newlineInCode,
    (state, dispatch) => {
      const { parent } = state.selection.$from;
      return parent.type === taskItem && parent.childCount === 0 && leaveTasks(state, dispatch);
    },
    splitListItem(listItem),
  ),
  "Shift-Enter": chainCommands(newlineInCode, breakLine),
  Backspace: chainCommands(undoInputRule, backspace),
  ArrowDown: leaveCode,
  Tab: chainCommands(sinkListItem(listItem), sinkTasks, insertTab, stayInList),
  "Shift-Tab": chainCommands(liftListItem(listItem), leaveTasks),
  "Mod-Alt-0": setBlockType(paragraph),
  ...Object.fromEntries(
    [1, 2, 3, 4, 5, 6].map((level) => [`Mod-Alt-${level}`, toggleBlock(heading, { level })]),
  ),
  ...Object.fromEntries(formatKeys),
};

/** Gives new tasks a number, which Jira requires, and removes duplicate IDs from copied blocks. */
function normalizeIds(tr: Transaction) {
  const known = new Set<string>();
  tr.doc.descendants(({ attrs }, pos) => {
    const isTask = "localId" in attrs;
    const extra = attrs.extra as Extra | null | undefined;
    const id = (isTask ? attrs.localId : extra?.attrs?.localId) as string | null | undefined;
    if (id && !known.has(id)) known.add(id);
    else if (isTask && id !== null) tr.setNodeAttribute(pos, "localId", newId());
    else if (id) {
      const { localId, ...others } = extra!.attrs!;
      tr.setNodeAttribute(pos, "extra", { ...extra, attrs: others });
    }
  });
}

export const numbering = new Plugin({
  appendTransaction(transactions, _, state) {
    if (!transactions.some(({ docChanged }) => docChanged)) return;
    const { tr } = state;
    normalizeIds(tr);
    return tr.docChanged ? tr : undefined;
  },
});
