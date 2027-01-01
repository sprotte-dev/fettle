import type { Node as EditorNode } from "prosemirror-model";
import type { EditorView, NodeViewConstructor } from "prosemirror-view";
import type { AdfNode } from "../shared/RichText";
import { pictureName } from "./pictures";

/**
 * Shows a part that only React can show, again with another node for the same place. Returns a
 * function that removes it.
 */
export type ShowKept = (node: AdfNode, place: HTMLElement) => () => void;

const kept =
  (tag: "div" | "span", show: ShowKept): NodeViewConstructor =>
  ({ attrs }, view) => {
    const node = attrs.node as AdfNode;
    const dom = document.createElement(tag);
    dom.className = "kept";
    dom.contentEditable = "false";
    dom.dataset.tip = "Fettle cannot edit this part, but you can delete it";
    // Only shown when there is nothing else to see, such as for a macro.
    dom.dataset.name = String(node.attrs?.extensionKey ?? node.type);
    // Between two such parts, Chromium moves the cursor to the start when the mouse is released.
    dom.addEventListener("click", () => view.focus());
    return { dom, destroy: show(node, dom), ignoreMutation: () => true };
  };

/** Stays the same while it gets finished, so that nothing flickers. */
const picture =
  (show: ShowKept): NodeViewConstructor =>
  (first, ...others) => {
    const view = kept("div", show)(first, ...others);
    const dom = view.dom;
    const name = pictureName(first.attrs.node);
    delete dom.dataset.tip;
    dom.dataset.name = name;
    return {
      ...view,
      update({ type, attrs }) {
        if (type !== first.type || pictureName(attrs.node) !== name) return false;
        show(attrs.node, dom);
        return true;
      },
    };
  };

/** The same levels as in `RichText`. */
const heading: NodeViewConstructor = ({ attrs }) => {
  const dom = document.createElement(`h${Math.min(attrs.level + 1, 6)}`);
  return { dom, contentDOM: dom };
};

const taskItem: NodeViewConstructor = (first, view, getPos) => {
  const dom = document.createElement("li");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.contentEditable = "false";
  box.tabIndex = -1;
  box.ariaLabel = "Done";
  const contentDOM = document.createElement("div");
  dom.append(box, contentDOM);
  const update = (node: EditorNode) => {
    if (node.type !== first.type) return false;
    box.checked = node.attrs.state === "DONE";
    return true;
  };
  update(first);
  // Nobody tells the box when the text becomes read-only.
  box.addEventListener("click", (event) => {
    if (!view.editable) event.preventDefault();
  });
  box.addEventListener("change", () => {
    const state = box.checked ? "DONE" : "TODO";
    view.dispatch(view.state.tr.setNodeAttribute(getPos()!, "state", state));
  });
  // The cursor stays where it is.
  box.addEventListener("mousedown", (event) => event.preventDefault());
  return {
    dom,
    contentDOM,
    update,
    stopEvent: ({ target }) => target === box,
    ignoreMutation: ({ target }) => !contentDOM.contains(target),
  };
};

export const views = (
  show: ShowKept,
  showPicture: ShowKept,
): Record<string, NodeViewConstructor> => ({
  heading,
  taskItem,
  picture: picture(showPicture),
  keptTop: kept("div", show),
  keptNested: kept("div", show),
  keptInline: kept("span", show),
});

/** Where something of this height can open next to a line without covering it, see `nextTo`. */
export function besideLine(view: EditorView, position: number, height: number) {
  const { left, top, bottom } = view.coordsAtPos(position);
  const hasSpace = innerHeight - bottom > height + 16;
  return { x: left, y: hasSpace ? bottom : top };
}
