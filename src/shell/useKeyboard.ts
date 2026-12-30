import { useEffect, useEffectEvent } from "react";
import { ACTION_IDS, ACTIONS, isActionKey, type ActionId, type Actions } from "../shared/actions";
import { isComposing, TEXT_FIELDS } from "../shared/keys";
import { isDialogOpen } from "../shared/Popover";

/** Holding the key down must not go on to the next step. */
const ONCE: ActionId[] = ["open", "fullView", "close"];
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
    if (isInDialog && id !== openDialog) return;

    const isPlain = !event.metaKey && !event.ctrlKey;
    if (isPlain && event.target instanceof Element && needsKey(event.target, event)) return;

    const run = ACTIONS[id].prepare?.(actions.context());
    if (!run) return;
    event.preventDefault();
    if (event.repeat && ONCE.includes(id)) return;
    run();
  });

  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
}

function needsKey(target: Element, { key, shiftKey }: KeyboardEvent) {
  if (target.closest(TEXT_FIELDS)) return true;
  if ((key === "Enter" || key === " ") && target.closest(CONTROLS)) return true;
  if (!target.closest(".issue") || !SCROLL_KEYS.includes(key)) return false;
  // With Shift, the arrow keys extend selected text.
  return !shiftKey || !getSelection()?.isCollapsed;
}
