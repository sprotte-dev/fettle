import { redo, undo, undoDepth } from "prosemirror-history";
import "prosemirror-gapcursor/style/gapcursor.css";
import type { Slice } from "prosemirror-model";
import { TextSelection, type Command, type EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import "prosemirror-view/style/prosemirror.css";
import {
  use,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ReactPortal,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { ActionsContext, isActionKey } from "../shared/actions";
import { useLinks } from "../shared/issueLinks";
import { isComposing, matchesKey } from "../shared/keys";
import { RichText, type AdfNode } from "../shared/RichText";
import { useAccount } from "../shared/saved";
import { open, write } from "./adf";
import { linkAddress, linkAt, setLink } from "./commands";
import { isSame } from "./document";
import type { EditorProps } from "./Editor";
import { LINK_SIZE, LinkDialog } from "./LinkDialog";
import { dropLine } from "./drop";
import { insertPictures, withoutWaiting } from "./paste";
import { filesIn, pastedFiles, pictureName } from "./pictures";
import { newId, schema } from "./schema";
import { newState } from "./state";
import { Toolbar } from "./Toolbar";
import { useMentions } from "./useMentions";
import { besideLine, views } from "./views";

/** Keeps the buttons below the text in sight. */
const SCROLL_SPACE = { top: 8, bottom: 84, left: 0, right: 0 };
const EMPTY = schema.nodes.paragraph.create();

export function RichEditor(props: EditorProps) {
  const { ref, label, placeholder, value, people, isReadOnly, fallback, children } = props;
  const { takesFocus, clicked, pictures } = props;
  const account = useAccount();
  const place = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const mounted = useRef<EditorView>(null);
  const [editor, setEditor] = useState<{ view: EditorView; state: EditorState } | null>();
  const { view, state } = editor ?? {};
  const isUnsafe = editor === null;
  /** What the parent knows. */
  const known = useRef(value);
  /** The parts that Fettle only passes on. React puts them where the editor wants them. */
  const [kept, setKept] = useState<ReadonlyMap<HTMLElement, ReactPortal>>(new Map());
  const [link, setLinkDialog] = useState<{ x: number; y: number }>();
  const [isFocused, setIsFocused] = useState(false);
  const mentions = useMentions(view, state, people, isFocused);

  function showIn(place: HTMLElement, content: ReactNode) {
    setKept((kept) =>
      new Map(kept).set(place, createPortal(content, place, kept.get(place)?.key ?? newId())),
    );
    return () =>
      setKept((kept) => {
        const others = new Map(kept);
        others.delete(place);
        return others;
      });
  }
  const showKept = useEffectEvent((node: AdfNode, place: HTMLElement) =>
    showIn(place, <RichText node={node} />),
  );
  const showPicture = useEffectEvent((node: AdfNode, place: HTMLElement) =>
    showIn(place, pictures ? pictures.show(node) : <RichText node={node} />),
  );

  const editLink = (view: EditorView) =>
    setLinkDialog(besideLine(view, view.state.selection.from, LINK_SIZE.height));

  const update = useEffectEvent((view: EditorView, state: EditorState) => {
    const isChanged = !state.doc.eq(view.state.doc);
    view.updateState(state);
    setEditor({ view, state });
    if (!isChanged) return;
    known.current = write(state.doc);
    props.onChange(known.current);
  });

  const onKeyDown = useEffectEvent((view: EditorView, event: KeyboardEvent) => {
    // The Enter that ends composing must not start a new line. Others may still start composing.
    if (isComposing(event)) return event.key === "Enter";
    if (mentions.onKey(event)) return true;
    if (isActionKey(event, "send")) {
      // Sending needs the latest text, which the parent only has after this.
      flushSync(() => finishAddress(view));
      send();
    } else if (isActionKey(event, "close")) {
      props.onCancel();
    } else if (matchesKey(event, "mod+k") && (!view.state.selection.empty || linkAt(view.state))) {
      editLink(view);
    } else {
      return false;
    }
    // Closing the editor removes it before the event reaches the element around it.
    event.stopPropagation();
    return true;
  });
  const send = useEffectEvent(() => props.onSend());
  const links = useLinks();
  /** The text stays on the screen. */
  const openLink = useEffectEvent((url: string) => links.open(url, true));

  /** Only opening a text must not change it. */
  function finishAddress(view: EditorView) {
    if (undoDepth(view.state) > 0) linkAddress(view.state, view.dispatch);
  }

  const onPaste = useEffectEvent((view: EditorView, event: ClipboardEvent) => {
    const nodes = (view.editable && pictures?.add(pastedFiles(event.clipboardData))) || [];
    if (nodes.length === 0) return false;
    event.preventDefault();
    insertPictures(view, nodes);
    return true;
  });

  const onDrop = useEffectEvent((view: EditorView, event: DragEvent) => {
    const place = dropLine.getState(view.state);
    if (typeof place !== "number" || !event.dataTransfer) return false;
    const { files, hasFolder } = filesIn(event.dataTransfer);
    const nodes = (!hasFolder && pictures?.add(files)) || [];
    if (nodes.length === 0) return false;
    event.preventDefault();
    insertPictures(view, nodes, place);
    view.focus();
    return true;
  });

  const transformPasted = useEffectEvent((slice: Slice) =>
    pictures ? slice : withoutWaiting(slice),
  );

  function removePicture(name: string) {
    const { tr, doc } = view!.state;
    doc.descendants((node, position) => {
      const isIt = node.type === schema.nodes.picture && pictureName(node.attrs.node) === name;
      if (isIt) tr.deleteRange(tr.mapping.map(position), tr.mapping.map(position + node.nodeSize));
    });
    view!.dispatch(tr);
  }

  const onBlur = useEffectEvent((view: EditorView) => {
    setIsFocused(false);
    finishAddress(view);
    props.onBlur?.();
  });

  function destroy() {
    mounted.current?.destroy();
    mounted.current = null;
  }
  useLayoutEffect(() => destroy, []);

  useLayoutEffect(() => {
    const current = mounted.current;
    if (current && value === known.current) return;
    const doc = open(value);
    if (!doc) {
      destroy();
      setEditor(null);
      setIsFocused(false);
      setLinkDialog(undefined);
      return;
    }
    if (current && isSame(value, known.current)) return;
    known.current = value;
    // Someone else has changed the text, or a part of it is sent.
    if (current) {
      const { doc: old, selection } = current.state;
      const state = newState(doc, account, old.content.size - selection.to);
      current.updateState(state);
      setEditor({ view: current, state });
      return;
    }
    const view: EditorView = new EditorView(
      { mount: place.current! },
      {
        state: newState(doc, account),
        nodeViews: views(showKept, showPicture),
        scrollThreshold: SCROLL_SPACE,
        scrollMargin: SCROLL_SPACE,
        dispatchTransaction: (tr) => update(view, view.state.apply(tr)),
        transformPasted,
        handleKeyDown: onKeyDown,
        handleDOMEvents: {
          paste: onPaste,
          drop: onDrop,
          blur: onBlur,
          focus(view) {
            setIsFocused(true);
            // A dialog that is removed after giving the focus back takes the cursor with it, and
            // typing would go nowhere.
            queueMicrotask(() => {
              const isLost = !view.dom.contains(getSelection()?.anchorNode ?? null);
              if (!view.isDestroyed && view.hasFocus() && isLost) view.focus();
            });
          },
          beforeinput(view, event) {
            // When macOS corrects a word or its first letter, WebKit would drop the formatting.
            if (event.inputType === "insertReplacementText") {
              const text = event.dataTransfer?.getData("text/plain") || event.data;
              const [range] = event.getTargetRanges();
              // A replacement can have several lines, which WebKit inserts better.
              if (!text || !range || text.includes("\n")) return false;
              const from = view.posAtDOM(range.startContainer, range.startOffset);
              const to = view.posAtDOM(range.endContainer, range.endOffset);
              const { tr, doc } = view.state;
              const word = doc.resolve(from).nodeAfter;
              if (!word?.isText) return false;
              event.preventDefault();
              view.dispatch(tr.replaceWith(from, to, schema.text(text, word.marks)));
              return true;
            }
            // From the menu of the window.
            const command = { historyUndo: undo, historyRedo: redo }[event.inputType];
            if (!command) return false;
            event.preventDefault();
            return command(view.state, view.dispatch);
          },
          click(_, event) {
            const link = (event.target as Element).closest("a");
            if (!link) return false;
            event.preventDefault();
            if (event.metaKey || event.ctrlKey) openLink(link.href);
            return false;
          },
        },
      },
    );
    mounted.current = view;
    setEditor({ view, state: view.state });
  }, [value, account]);

  const finish = pictures?.finish;
  useLayoutEffect(() => {
    if (!finish || !view || view.isDestroyed) return;
    const { tr, doc } = view.state;
    doc.descendants((node, position) => {
      const finished = node.type === schema.nodes.picture && finish(node.attrs.node);
      if (finished) tr.setNodeAttribute(position, "node", finished);
    });
    // Undoing brings the placeholder back at most for a moment.
    if (tr.docChanged) view.dispatch(tr.setMeta("addToHistory", false));
  }, [view, state?.doc, finish]);

  const actions = use(ActionsContext);
  // Only now, all parts have their size.
  const takeFocus = useEffectEvent((view: EditorView) => {
    // The user can have gone to the other half meanwhile.
    if (!takesFocus || actions?.shell.isActive() === false) return;
    const position = clicked && view.posAtCoords({ left: clicked.x, top: clicked.y })?.pos;
    const { tr } = view.state;
    if (position) tr.setSelection(TextSelection.near(tr.doc.resolve(position)));
    view.focus();
    view.dispatch(tr.scrollIntoView());
  });
  useLayoutEffect(() => {
    if (view && !view.isDestroyed) takeFocus(view);
  }, [view]);

  const isEmpty = state?.doc.childCount === 1 && state.doc.firstChild!.eq(EMPTY);
  useLayoutEffect(() => {
    if (!view || view.isDestroyed) return;
    view.setProps({
      editable: () => !isReadOnly,
      attributes: {
        class: "editor-text rich-text",
        role: "textbox",
        tabindex: "0",
        "aria-label": label,
        "aria-multiline": "true",
        ...(isReadOnly && { "aria-readonly": "true" }),
        ...(mentions.activeId && { "aria-activedescendant": mentions.activeId }),
        ...(isEmpty && placeholder && { "data-placeholder": placeholder }),
      },
    });
  }, [view, isReadOnly, label, placeholder, isEmpty, mentions.activeId]);

  // Without this, it would have the focus from before, but no cursor.
  useLayoutEffect(() => {
    if (view && !view.isDestroyed && !isReadOnly && document.activeElement === view.dom)
      view.focus();
  }, [view, isReadOnly]);

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        // ProseMirror ignores this while the text is read-only, and the next keys would run actions.
        if (view?.editable) view.focus();
        else view?.dom.focus();
        // What is below the text matters as well, such as who can read it.
        footer.current?.scrollIntoView({ block: "nearest" });
      },
    }),
    [view],
  );

  function run(command: Command) {
    if (view) command(view.state, view.dispatch);
  }

  return (
    <div
      className="editor"
      onKeyDown={(event) => {
        // While the text is read-only, ProseMirror ignores all keys.
        const isIgnored = !event.defaultPrevented && !isComposing(event.nativeEvent);
        const isCancel = isIgnored && isActionKey(event, "close");
        if (isCancel) props.onCancel();
        // The window must not run an action with a key that the editor has used.
        if (isCancel || event.defaultPrevented) event.stopPropagation();
      }}
    >
      <div
        ref={place}
        className="editor-text rich-text"
        data-takes-pictures={(pictures?.isAllowed && !isReadOnly) || undefined}
        hidden={isUnsafe}
      />
      {isUnsafe && fallback}
      {[...kept.values()]}
      <div ref={footer} className="editor-footer">
        {view && pictures?.report({ remove: removePicture, focus: () => view.focus() })}
        {children}
        {state && !isReadOnly && (
          <Toolbar
            state={state}
            run={run}
            onLink={() => editLink(view!)}
            focus={() => view!.focus()}
          />
        )}
      </div>
      {mentions.list}
      {link && (
        <LinkDialog
          anchor={link}
          href={linkAt(view!.state)?.href}
          onClose={() => setLinkDialog(undefined)}
          onSave={(href) => {
            run(setLink(href));
            setLinkDialog(undefined);
          }}
        />
      )}
    </div>
  );
}
