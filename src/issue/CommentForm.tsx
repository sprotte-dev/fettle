import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { ACTIONS, actionKey, isActionKey } from "../shared/actions";
import { isComposing } from "../shared/keys";
import { useText } from "./useText";

interface Props {
  issueId: string;
  /** How many comments are above the form. */
  count: number;
  field: RefObject<HTMLTextAreaElement | null>;
  /** Called when the user is done with the text field. */
  onLeave: () => void;
}

export function CommentForm({ issueId, count, field, onLeave }: Props) {
  const form = useRef<HTMLFormElement>(null);
  const comment = useText(issueId, "comment", { text: "", before: null });

  // A new comment above pushes the text field down while the user is still in it.
  useEffect(() => {
    if (document.activeElement === field.current) {
      form.current?.scrollIntoView({ block: "nearest" });
    }
  }, [count, field]);

  function send() {
    const value = comment.text.trim();
    if (value) comment.save({ field: "comment", value });
  }

  function onKeyDown(event: KeyboardEvent) {
    if (isComposing(event.nativeEvent)) return;
    if (isActionKey(event, "send")) {
      event.preventDefault();
      send();
    } else if (isActionKey(event, "close")) {
      // Otherwise the window would close the issue.
      event.stopPropagation();
      onLeave();
    }
  }

  return (
    <form
      ref={form}
      className="text-form"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <textarea
        ref={field}
        rows={3}
        aria-label="Add a comment"
        placeholder="Add a comment"
        readOnly={!comment.isRead}
        value={comment.text}
        onChange={(event) => comment.change(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={comment.flush}
      />
      {comment.error !== undefined && <p role="alert">{comment.error}</p>}
      <button disabled={!comment.text.trim()}>
        Comment <kbd>{actionKey(ACTIONS.send)}</kbd>
      </button>
    </form>
  );
}
