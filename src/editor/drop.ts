// A line that shows where a picture goes while the user holds it above the text.
import { Fragment, Slice } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import { dropPoint } from "prosemirror-transform";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { mayHavePictures, placeholder, takesPictures } from "./pictures";
import { schema } from "./schema";

const ANY = new Slice(Fragment.from(schema.nodes.picture.create({ node: placeholder("") })), 0, 0);

/** The texts that files are above. */
const below = new WeakSet<EditorView>();

/** Without parts of the text itself, which can contain files too. */
const hasFiles = (view: EditorView, { dataTransfer }: DragEvent) =>
  !view.dragging && dataTransfer!.types.includes("Files");

/** Its state is the position in the document, always between two blocks. */
export const dropLine: Plugin<number | null> = new Plugin<number | null>({
  state: {
    init: () => null,
    apply(tr, position) {
      const moved: number | null | undefined = tr.getMeta(dropLine);
      if (moved !== undefined) return moved;
      return tr.docChanged ? null : position;
    },
  },
  props: {
    decorations(state) {
      const position = dropLine.getState(state);
      if (typeof position !== "number") return null;
      return DecorationSet.create(state.doc, [Decoration.widget(position, draw)]);
    },
    handleDOMEvents: {
      dragover(view, event) {
        const dataTransfer = event.dataTransfer!;
        if (!hasFiles(view, event) || !takesPictures(view.dom) || !mayHavePictures(dataTransfer)) {
          return false;
        }
        below.add(view);
        event.preventDefault();
        dataTransfer.dropEffect = "copy";
        move(view, placeAt(view, event));
        return true;
      },
      dragleave(view) {
        below.delete(view);
        // Also happens between two parts of the same text, but then the next event follows at once.
        setTimeout(() => {
          if (!below.has(view) && !view.isDestroyed) move(view, null);
        }, 100);
      },
      drop(view, event) {
        move(view, null);
        // The page attaches what is left. ProseMirror would only insert the names as text.
        return hasFiles(view, event);
      },
    },
  },
});

function draw() {
  const line = document.createElement("div");
  line.className = "drop-line";
  return line;
}

function move(view: EditorView, position: number | null) {
  const { state } = view;
  if (dropLine.getState(state) !== position) view.dispatch(state.tr.setMeta(dropLine, position));
}

/** The closest place between two blocks, so that no word is divided. */
function placeAt(view: EditorView, { clientX, clientY }: DragEvent) {
  const { doc } = view.state;
  const at = view.posAtCoords({ left: clientX, top: clientY });
  if (!at) return null;
  const { pos, inside } = at;
  const block = inside < 0 ? null : doc.nodeAt(inside);
  // The cursor goes on in an empty line instead of leaving it above the picture.
  if (block?.isTextblock && block.content.size === 0) return dropPoint(doc, inside, ANY);
  // The position in front of another picture says nothing about the closer side.
  if (block?.isBlock && block.isAtom) {
    const { top, bottom } = (view.nodeDOM(inside) as Element).getBoundingClientRect();
    const isBehind = clientY > (top + bottom) / 2;
    return dropPoint(doc, isBehind ? inside + block.nodeSize : inside, ANY);
  }
  return dropPoint(doc, pos, ANY);
}
