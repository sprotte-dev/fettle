import type { ComponentProps } from "react";

/** Puts the cursor behind the text when the field appears. */
export function TextField(props: ComponentProps<"textarea">) {
  return <textarea ref={focusEnd} {...props} />;
}

/** Outside of the component, because React calls a new function again after every change. */
function focusEnd(element: HTMLTextAreaElement | null) {
  element?.focus();
  element?.setSelectionRange(element.value.length, element.value.length);
}

/** Whether a click was the end of selecting text. */
export const hasSelection = () => getSelection()?.isCollapsed === false;

interface UnsavedProps {
  text: string;
  onContinue: () => void;
  onDiscard: () => void;
}

/** Shows a text that the user has left without saving it. */
export function Unsaved({ text, onContinue, onDiscard }: UnsavedProps) {
  return (
    <p className="unsaved">
      <span>
        <span className="muted">Not saved:</span> {text || "(empty)"}
      </span>
      <button type="button" onClick={onContinue}>
        Continue
      </button>
      <button type="button" onClick={onDiscard}>
        Discard
      </button>
    </p>
  );
}
