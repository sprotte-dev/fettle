import { useEffect, useEffectEvent } from "react";
import { ACTION_IDS, isActionKey, type ActionId, type Actions } from "../shared/actions";
import { isComposing, TEXT_FIELDS } from "../shared/keys";
import { isDialogOpen } from "../shared/Popover";

/** Holding the key down must not go on to the next step or undo it. */
const ONCE: ActionId[] = [
  "open",
  "fullView",
  "close",
  "openInTab",
  "openBeside",
  "otherHalf",
  "newTab",
  "closeTab",
  "tick",
  "watch",
  "flag",
];
/** These use Enter and Space themselves. */
const CONTROLS = "button, a, summary";
/** The open issue scrolls with these while it has the focus. */
const SCROLL_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", " "];

/** Runs the action whose key is pressed, unless the focused element needs the key itself. */
export function useKeyboard(actions: Actions, openDialog: string | undefined) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (isComposing(event)) return;
    const id = ACTION_IDS.find((id) => isActionKey(event, id));
    if (!id) return;
    // Dialogs keep the keys to themselves, except that some close with the key that opens them.
    const isInDialog = isDialogOpen();
    if (isInDialog && id !== openDialog) {
      // Otherwise, macOS would close the window with all of its tabs.
      if (id === "closeTab" && actions.parts.ways?.closeTab) event.preventDefault();
      return;
    }

    const target = event.target instanceof Element ? event.target : undefined;
    const control = id === "openInTab" && target?.closest(CONTROLS);
    if (control) {
      event.preventDefault();
      if (!event.repeat) control.dispatchEvent(new MouseEvent("click", withKeys(event)));
      return;
    }
    if (target && needsKey(target, event)) return;

    // Also when there is nothing to do any more. The menu would close the window after the last tab.
    if (event.repeat && ONCE.includes(id)) return event.preventDefault();

    const run = actions.prepare(id);
    if (!run) return;
    event.preventDefault();
    run();
  });

  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
}

/** WebKit does not click a button that has the focus when Cmd is held. */
const withKeys = ({ metaKey, ctrlKey }: KeyboardEvent): MouseEventInit => ({
  bubbles: true,
  cancelable: true,
  metaKey,
  ctrlKey,
});

function needsKey(target: Element, { key, shiftKey, metaKey, ctrlKey }: KeyboardEvent) {
  const isWriting = target.closest(TEXT_FIELDS) !== null;
  // There, they move the cursor to the start or end of the line, send the text or select all of it.
  if (metaKey || ctrlKey) {
    return isWriting && (key.startsWith("Arrow") || key === "Enter" || key.toLowerCase() === "a");
  }
  if (isWriting) return true;
  if ((key === "Enter" || key === " ") && target.closest(CONTROLS)) return true;
  if (!target.closest(".issue") || !SCROLL_KEYS.includes(key)) return false;
  // With Shift, the arrow keys extend selected text.
  return !shiftKey || !getSelection()?.isCollapsed;
}
