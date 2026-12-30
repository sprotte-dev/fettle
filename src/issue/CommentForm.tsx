import { useEffect, useRef, useState, type RefObject } from "react";
import type { Audience, IssueDetails } from "../backend";
import { trim } from "../editor/document";
import { Editor, type EditorHandle, type People } from "../editor/Editor";
import { ACTIONS, actionKey } from "../shared/actions";
import { useText, withText } from "./useText";

interface Props {
  details: IssueDetails;
  people: People;
  field: RefObject<EditorHandle | null>;
  /** Called when the user is done with the text field. */
  onLeave: () => void;
}

const AUDIENCES: Record<Audience, string> = {
  team: "Only your team",
  customers: "Customers can see this",
};

export function CommentForm({ details, people, field, onLeave }: Props) {
  const { id, hasCustomers, comments } = details;
  const form = useRef<HTMLFormElement>(null);
  const comment = useText(id, "comment", { text: "", document: null, before: null });
  /** Chosen before there is a text that can remember it. */
  const [chosen, setChosen] = useState<Audience>();
  const audience = hasCustomers ? (comment.audience ?? chosen ?? "team") : undefined;
  const body = trim(comment.document);

  // A new comment above pushes the text field down while the user is still in it.
  useEffect(() => {
    if (form.current?.contains(document.activeElement)) {
      form.current.scrollIntoView({ block: "nearest" });
    }
  }, [comments.length]);

  function choose(audience: Audience) {
    setChosen(audience);
    if (comment.isChanged) comment.change({ ...withText(comment.document), audience });
  }

  function send() {
    if (!body) return;
    // The next comment starts with the team again.
    setChosen(undefined);
    void comment.save({ field: "comment", value: { body, audience } });
  }

  return (
    <form
      ref={form}
      className="text-form"
      data-audience={audience}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <Editor
        ref={field}
        label="Add a comment"
        placeholder="Add a comment"
        value={comment.document}
        onChange={(document) => comment.change({ ...withText(document), audience })}
        people={people}
        onSend={send}
        onCancel={onLeave}
        onBlur={comment.flush}
        isReadOnly={!comment.isRead}
      >
        {comment.error !== undefined && <p role="alert">{comment.error}</p>}
        {hasCustomers === null && (
          <p className="muted">If this project has customers, only your team will see this.</p>
        )}
        {audience && (
          <fieldset
            className="audience"
            aria-label="Who can read the comment"
            // Otherwise, the text would lose the focus and Cmd+Enter would do nothing in WebKit.
            onMouseDown={(event) => event.preventDefault()}
          >
            {(Object.keys(AUDIENCES) as Audience[]).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="audience"
                  checked={audience === value}
                  disabled={!comment.isRead}
                  onChange={() => choose(value)}
                />
                {AUDIENCES[value]}
              </label>
            ))}
          </fieldset>
        )}
        <button disabled={!body}>
          Comment <kbd>{actionKey(ACTIONS.send)}</kbd>
        </button>
      </Editor>
    </form>
  );
}
