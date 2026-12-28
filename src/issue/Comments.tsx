import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { openInJira, type IssueDetails } from "../backend";
import { ACTIONS, actionKey, isActionKey } from "../shared/actions";
import { fullDate } from "../shared/dates";
import { saveEdit } from "../shared/saved";
import { RichText } from "../shared/RichText";

/** Unsent texts by issue, so that a look at another issue does not lose them. */
const drafts = new Map<string, string>();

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
  const [text, setText] = useState(drafts.get(issueId) ?? "");
  const [error, setError] = useState<string>();

  // A new comment above pushes the text field down while the user is still in it.
  useEffect(() => {
    if (document.activeElement === field.current) {
      form.current?.scrollIntoView({ block: "nearest" });
    }
  }, [count, field]);

  function changeText(text: string) {
    setText(text);
    drafts.set(issueId, text);
  }

  async function send() {
    if (!text.trim()) return;
    changeText("");
    try {
      await saveEdit(issueId, { field: "comment", value: text.trim() });
      setError(undefined);
    } catch (error) {
      changeText(text);
      setError(String(error));
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (isActionKey(event, "sendComment")) {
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
        value={text}
        onChange={(event) => changeText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {error !== undefined && <p role="alert">{error}</p>}
      <button disabled={!text.trim()}>
        Comment <kbd>{actionKey(ACTIONS.sendComment)}</kbd>
      </button>
    </form>
  );
}
