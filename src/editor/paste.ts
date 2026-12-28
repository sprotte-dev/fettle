// Text from elsewhere. ProseMirror only takes over what the schema knows, so no other HTML gets in.
import { createParagraphNear } from "prosemirror-commands";
import { Slice } from "prosemirror-model";
import { NodeSelection, Plugin } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { toDocument, toText } from "../shared/plainText";
import { open, writePart } from "./adf";
import { safeUrl, schema } from "./schema";

const { keptNested, keptTop } = schema.nodes;

export const inserting = new Plugin({
  props: {
    transformPastedHTML: withLists,
    clipboardTextParser: (text) =>
      Slice.maxOpen(open(toDocument(text.replace(/\r\n?/g, "\n")))!.content),
    clipboardTextSerializer: ({ content }) => toText(writePart(content)),
    handlePaste(view, _, { content }) {
      leaveKept(view);
      return pasteAddress(view, content.textBetween(0, content.size, "\n").trim());
    },
    handleTextInput(view) {
      leaveKept(view);
      return false;
    },
    // Input methods and dictation write without a key.
    handleDOMEvents: {
      compositionstart: leaveKept,
      beforeinput(view, { inputType }) {
        if (inputType.startsWith("insert")) leaveKept(view);
      },
    },
  },
});

/** Writing goes on below a selected part that only Jira can restore, instead of replacing it. */
function leaveKept({ state, dispatch }: EditorView) {
  const { selection } = state;
  if (!(selection instanceof NodeSelection)) return;
  if ([keptTop, keptNested].includes(selection.node.type)) createParagraphNear(state, dispatch);
}

function pasteAddress({ state, dispatch }: EditorView, text: string) {
  const href = /^https?:\/\/\S+$/.test(text) && safeUrl(text);
  const { empty, $from, from, to } = state.selection;
  if (!href || $from.parent.type.spec.code) return false;
  const link = schema.mark("link", { attrs: { href } });
  const tr = empty ? state.tr.replaceSelectionWith(schema.text(text, [link]), false) : state.tr;
  if (!empty) tr.addMark(from, to, link);
  dispatch(tr.scrollIntoView());
  return true;
}

/** Word writes lists as paragraphs with a style that only Word knows. */
export function withLists(html: string) {
  if (!html.includes("mso-list")) return html;
  const page = new DOMParser().parseFromString(html, "text/html");
  /** The lists that are open at this point, from the outermost to the innermost. */
  let open: Element[] = [];
  const innermost = () => open[open.length - 1];
  let last: Element | null = null;
  for (const line of page.querySelectorAll("[style*='mso-list']")) {
    const level = /mso-list:[^;]*\blevel(\d)/.exec(line.getAttribute("style")!)?.[1];
    if (!level) continue;
    const marker = line.querySelector("[style*='mso-list:Ignore' i]");
    const tag = /^\s*\(?[\da-z]+[.)]/i.test(marker?.textContent ?? "") ? "ol" : "ul";
    marker?.remove();

    if (line.previousElementSibling !== last) open = [];
    open.length = Math.min(open.length, +level);
    if (open.length === +level && innermost().localName !== tag) open.pop();
    const item = page.createElement("li");
    if (open.length < +level) {
      const list = page.createElement(tag);
      if (open.length === 0) line.before(list);
      else innermost().lastElementChild!.append(list);
      open.push(list);
    }
    innermost().append(item);
    item.append(...line.childNodes);
    line.remove();
    last = open[0];
  }
  return page.body.innerHTML;
}
