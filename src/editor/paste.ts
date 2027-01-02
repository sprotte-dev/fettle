// Text from elsewhere. ProseMirror only takes over what the schema knows, so no other HTML gets in.
import { createParagraphNear } from "prosemirror-commands";
import { Fragment, Slice } from "prosemirror-model";
import { NodeSelection, Plugin, Selection, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { fromLines, toText } from "../shared/plainText";
import type { AdfNode } from "../shared/RichText";
import { safeUrl } from "../shared/urls";
import { open, writePart } from "./adf";
import { linkText } from "./commands";
import { waitingPictures } from "./pictures";
import { rememberCopy, schema, withoutOtherBlocks, withoutOthers } from "./schema";

const { keptNested, keptTop, paragraph, picture } = schema.nodes;
// ProseMirror serializes drags through transformCopied before it sets view.dragging.
const startingDrag = new WeakSet<EditorView>();

/** `account` is whose text it is. */
export const inserting = (account: string) =>
  new Plugin({
    props: {
      transformCopied(slice, view) {
        return rememberCopy(slice, startingDrag.delete(view) ? "drag" : "clipboard", account);
      },
      transformPastedHTML: (html) => withLists(withoutOthers(html, account)),
      transformPasted: (slice) => withoutOtherBlocks(slice, account),
      clipboardTextParser: (text) =>
        Slice.maxOpen(open(fromLines(text.replace(/\r\n?/g, "\n")))!.content),
      clipboardTextSerializer: ({ content }) => toText(writePart(content)),
      handlePaste(view, _, { content }) {
        leaveKept(view);
        if (content.childCount !== 1) return false;
        let node = content.firstChild!;
        if (node.type === schema.nodes.paragraph && !node.attrs.extra && node.childCount === 1) {
          node = node.firstChild!;
        }
        if (!node.text || node.marks.length) return false;
        return pasteAddress(view, node.text.trim());
      },
      handleTextInput(view) {
        leaveKept(view);
        return false;
      },
      handleDOMEvents: {
        dragstart(view, event) {
          if (event.dataTransfer && !event.defaultPrevented) startingDrag.add(view);
        },
        dragend() {
          rememberCopy(Slice.empty, "drag", account);
        },
        // Input methods and dictation write without a key.
        compositionstart: leaveKept,
        beforeinput(view, { inputType }) {
          if (inputType.startsWith("insert")) leaveKept(view);
        },
      },
    },
  });

/** Writing must not replace a selected block that only Jira can restore. */
function leaveKept({ state, dispatch }: EditorView) {
  const { selection } = state;
  if (!(selection instanceof NodeSelection)) return;
  if ([keptTop, keptNested, picture].includes(selection.node.type)) {
    createParagraphNear(state, dispatch);
  }
}

/** For a text that cannot wait for pictures, because nothing attaches them there. */
export function withoutWaiting({ content, openStart, openEnd }: Slice) {
  const clean = (part: Fragment): Fragment =>
    Fragment.from(
      part.content.map((node) =>
        node.type === picture && waitingPictures(node.attrs.node).length > 0
          ? paragraph.create()
          : node.copy(clean(node.content)),
      ),
    );
  return new Slice(clean(content), openStart, openEnd);
}

/**
 * Puts pictures at a position, or else where the cursor is or for what is selected. The cursor goes
 * on behind them.
 */
export function insertPictures(view: EditorView, nodes: AdfNode[], place?: number) {
  if (place === undefined) leaveKept(view);
  const { tr } = view.state;
  if (place === undefined) tr.deleteSelection();
  const pictures = Fragment.from(nodes.map((node) => picture.create({ node })));
  let position = place ?? tr.selection.from;
  // Divides the blocks around the cursor until one of them allows pictures.
  for (;;) {
    const $position = tr.doc.resolve(position);
    const { parent, parentOffset } = $position;
    const index = $position.index();
    if (parent.canReplaceWith(index, index, picture)) break;
    if (parentOffset === 0) position = $position.before();
    else if (parentOffset === parent.content.size) position = $position.after();
    else {
      tr.split(position);
      position++;
    }
  }
  tr.insert(position, pictures);
  const end = position + pictures.size;
  const $end = tr.doc.resolve(end);
  let cursor = Selection.findFrom($end, 1, true);
  // Who pastes goes on writing there. Dropping only needs a line when there is none below.
  if (!cursor || (place === undefined && !$end.nodeAfter?.isTextblock)) {
    tr.insert(end, paragraph.create());
    cursor = TextSelection.create(tr.doc, end + 1);
  }
  view.dispatch(tr.setSelection(cursor).scrollIntoView());
}

function pasteAddress({ state, dispatch }: EditorView, text: string) {
  const href = /^https?:\/\/\S+$/.test(text) && safeUrl(text);
  const { empty, $from, from, to } = state.selection;
  if (!href || $from.parent.type.spec.code) return false;
  const link = schema.mark("link", { attrs: { href } });
  const tr = empty ? state.tr.replaceSelectionWith(schema.text(text, [link]), false) : state.tr;
  if (!empty) linkText(tr, from, to, link);
  if (tr.docChanged) dispatch(tr.scrollIntoView());
  return true;
}

/** Word writes lists as paragraphs with a style that only Word knows. */
export function withLists(html: string) {
  if (!html.includes("mso-list")) return html;
  const page = new DOMParser().parseFromString(html, "text/html");
  /** The lists that are open at this point, from the outermost to the innermost. */
  const open: { level: number; list: Element }[] = [];
  const innermost = () => open[open.length - 1];
  let last: Element | null = null;
  for (const line of page.querySelectorAll("[style*='mso-list']")) {
    const style = line.getAttribute("style")!;
    const level = Number(/mso-list:[^;]*\blevel([1-9])(?=\s|;|$)/.exec(style)?.[1]);
    if (!level) continue;
    const marker = line.querySelector("[style*='mso-list:Ignore' i]");
    const tag = /^\s*\(?[\da-z]+[.)]/i.test(marker?.textContent ?? "") ? "ol" : "ul";
    marker?.remove();

    if (line.previousElementSibling !== last) open.length = 0;
    // A copied sublist can start at any level or skip levels.
    while (open.length && innermost().level > level) open.pop();
    if (innermost()?.level === level && innermost().list.localName !== tag) open.pop();
    const item = page.createElement("li");
    if (innermost()?.level !== level) {
      const list = page.createElement(tag);
      if (open.length === 0) line.before(list);
      else innermost().list.lastElementChild!.append(list);
      open.push({ level, list });
    }
    innermost().list.append(item);
    item.append(...line.childNodes);
    line.remove();
    last = open[0].list;
  }
  return page.body.innerHTML;
}
