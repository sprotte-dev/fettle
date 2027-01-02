import { useLayoutEffect, type ComponentProps, type RefObject } from "react";
import { useActions } from "../shared/actions";
import { GrowingTextarea } from "../shared/GrowingTextarea";

interface FieldProps extends ComponentProps<"textarea"> {
  ref: RefObject<HTMLTextAreaElement | null>;
}

/**
 * Puts the cursor behind the text when the field appears. That can take a while, and the user can have
 * gone to the other half.
 */
export function TextField({ ref, ...props }: FieldProps) {
  const { isActive } = useActions().shell;
  useLayoutEffect(() => {
    const element = ref.current!;
    // In WebKit, setting the cursor takes the focus as well.
    if (!isActive()) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, [ref, isActive]);
  return <GrowingTextarea ref={ref} {...props} />;
}

/** Whether a click was the end of selecting text. */
export const hasSelection = () => getSelection()?.isCollapsed === false;

interface UnsavedProps {
  text: string;
  onContinue: () => void;
  onDiscard: () => void;
}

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
