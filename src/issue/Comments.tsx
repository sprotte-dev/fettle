import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { openInJira, type IssueDetails } from "../backend";
import { ACTIONS, actionKey, isActionKey } from "../shared/actions";
import { fullDate } from "../shared/dates";
import { isComposing } from "../shared/keys";
import { RichText } from "../shared/RichText";
import { useText } from "./useText";

interface Props {
  details: IssueDetails;
  field: RefObject<HTMLTextAreaElement | null>;
  /** Called when the user is done with the text field. */
  onLeave: () => void;
}

export function Comments({ details, field, onLeave }: Props) {
  const { id, comments, commentCount } = details;
  return (
    <section className="comments" aria-label="Comments">
      <h2>Comments</h2>
      {commentCount > comments.length && (
        <button onClick={() => openInJira(id)}>
          Show all {commentCount} comments in Jira
        </button>
      )}
      {comments.map((comment) => (
        <article key={comment.id}>
          <p>
            <strong>{comment.author ?? "Unknown"}</strong>{" "}
            <span className="muted">
              {comment.isWaiting ? "Not sent yet" : fullDate(comment.created)}
            </span>
          </p>
          <div className="rich-text">
            <RichText node={comment.body} />
          </div>
        </article>
      ))}
      <CommentForm
        issueId={id}
        count={comments.length}
        field={field}
        onLeave={onLeave}
      />
    </section>
  );
}

interface FormProps extends Pick<Props, "field" | "onLeave"> {
  issueId: string;
  count: number;
}

function CommentForm({ issueId, count, field, onLeave }: FormProps) {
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
