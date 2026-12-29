// The only place that knows how keys are called and which modifier the system uses.

/** Fettle is made for the Mac, and later for Windows. */
const IS_MAC = !navigator.userAgent.includes("Windows");

/** Whoever is in one of these is writing. */
export const TEXT_FIELDS = "input, textarea, select, [role=textbox]";

const LABELS: Record<string, string> = {
  mod: IS_MAC ? "⌘" : "Ctrl+",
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
  const [mod, other] = IS_MAC ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
  return (
    // Caps Lock turns letters into capitals.
    event.key.toLowerCase() === parts[parts.length - 1].toLowerCase() &&
    mod === parts.includes("mod") &&
    // It depends on the keyboard whether a question mark needs Shift.
    (key === "?" || event.shiftKey === parts.includes("shift")) &&
    !other &&
    !event.altKey
  );
}

/**
 * Whether the key belongs to an input method that composes a character. WebKit reports the Enter
 * that ends composing only afterwards, but with this code.
 */
export const isComposing = ({ isComposing, keyCode }: KeyboardEvent) =>
  isComposing || keyCode === 229;
