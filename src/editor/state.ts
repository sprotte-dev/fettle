import { baseKeymap } from "prosemirror-commands";
import { gapCursor } from "prosemirror-gapcursor";
import { history } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import type { Node as EditorNode } from "prosemirror-model";
import { EditorState, Plugin, TextSelection } from "prosemirror-state";
import { dropLine } from "./drop";
import { KEYS, linkBeforeBreak, numbering } from "./commands";
import { inserting } from "./paste";
import { typing } from "./rules";

/** Runs in front of everything that ends a word, and lets it happen. */
const linking = new Plugin({
  props: {
    handleTextInput({ state, dispatch }, _from, _to, text) {
      if (/^\s$/.test(text)) linkBeforeBreak(state, dispatch);
      return false;
    },
    handleKeyDown({ state, dispatch }, { key }) {
      if (key === "Enter") linkBeforeBreak(state, dispatch);
      return false;
    },
  },
});

const plugins = [
  dropLine,
  typing,
  keymap(KEYS),
  keymap(baseKeymap),
  history(),
  gapCursor(),
  numbering,
];

/** `account` is whose text it is. `fromEnd` is how far the cursor is away from the end. */
export function newState(doc: EditorNode, account: string, fromEnd = 0) {
  const position = Math.max(doc.content.size - fromEnd, 0);
  const selection = TextSelection.near(doc.resolve(position), -1);
  return EditorState.create({ doc, selection, plugins: [linking, inserting(account), ...plugins] });
}
