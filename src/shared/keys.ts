// The only place that knows how keys are called and which modifier the system uses.

/** Fettle is made for the Mac, and later for Windows. */
const IS_MAC = !navigator.userAgent.includes("Windows");

/** Whoever is in one of these is writing. */
export const TEXT_FIELDS = "input, textarea, select, [role=textbox]";

/** After a restart, or when the element that had the focus is gone. */
export const hasNoFocus = () => document.activeElement === document.body;

/** What the user goes through while the page behind it changes: the tabs, and the sidebar on top of it. */
const KEEPS_FOCUS = "[role=tablist], .sidebar-backdrop + .sidebar";

/** Whether a page that has just loaded gets the focus. An issue that is open next to it keeps it. */
export const isFocusFree = (isIssueOpen: boolean) =>
  hasNoFocus() || !(isIssueOpen || document.activeElement?.closest(KEEPS_FOCUS));

const LABELS: Record<string, string> = {
  mod: IS_MAC ? "⌘" : "Ctrl+",
  ctrl: IS_MAC ? "⌃" : "Ctrl+",
  shift: IS_MAC ? "⇧" : "Shift+",
  Enter: "↵",
  Escape: "Esc",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  " ": "Space",
};

/** Turns a key such as "mod+k" into "⌘K". */
export const keyLabel = (key: string) =>
  key
    .split("+")
    .map((part) => LABELS[part] ?? (part.length === 1 ? part.toUpperCase() : part))
    .join("");

export function matchesKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  key: string,
) {
  const parts = key.split("+");
  const needsMod = parts.includes("mod");
  return (
    // Caps Lock turns letters into capitals.
    event.key.toLowerCase() === parts[parts.length - 1].toLowerCase() &&
    event.metaKey === (IS_MAC && needsMod) &&
    event.ctrlKey === (parts.includes("ctrl") || (!IS_MAC && needsMod)) &&
    // It depends on the keyboard whether a question mark needs Shift.
    (key === "?" || event.shiftKey === parts.includes("shift")) &&
    !event.altKey
  );
}

/** Whether a click or Enter opens something in a new tab. */
export const isForTab = ({ metaKey, ctrlKey }: Pick<MouseEvent, "metaKey" | "ctrlKey">) =>
  IS_MAC ? metaKey : ctrlKey;

/**
 * Whether the key belongs to an input method that composes a character. WebKit reports the Enter
 * that ends composing only afterwards, but with this code.
 */
export const isComposing = ({ isComposing, keyCode }: KeyboardEvent) =>
  isComposing || keyCode === 229;
