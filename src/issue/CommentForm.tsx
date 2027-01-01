import { useEffect, useRef, useState, type RefObject } from "react";
import type { Audience, IssueDetails } from "../backend";
import { trim } from "../editor/document";
import { Editor, type EditorHandle, type People } from "../editor/Editor";
import { ACTIONS, actionKey } from "../shared/actions";
import { replyTo } from "../shared/drafts";
import { hasNoFocus } from "../shared/keys";
import type { Thread } from "./threads";
import { usePictures } from "./usePictures";
import { useText, withText } from "./useText";

interface Props {
  details: IssueDetails;
  people: People;
  field?: RefObject<EditorHandle | null>;
  /** What the comment replies to. */
  thread?: Thread;
  onFocus?: () => void;
  /** Called when the user is done with the text field. */
  onLeave: () => void;
}

const AUDIENCES: Record<Audience, string> = {
  team: "Only your team",
  customers: "Customers can see this",
};

export function CommentForm({ details, people, field, thread, onFocus, onLeave }: Props) {
  const { id, hasCustomers, comments } = details;
  const form = useRef<HTMLFormElement>(null);
  const draft = thread ? replyTo(thread.id) : "comment";
  const comment = useText(id, draft, { text: "", document: null, before: null });
  /** Chosen before there is a text that can remember it. */
  const [chosen, setChosen] = useState<Audience>();
  // Customers cannot see what an internal comment is about. In doubt, it is one.
  const isForTeam = thread !== undefined && thread.first?.isInternal !== false;
  const wanted = isForTeam ? "team" : (comment.audience ?? chosen ?? "team");
  const audience = hasCustomers ? wanted : undefined;
  const body = trim(comment.document);
  const { pictures, isWaiting } = usePictures(details, comment.document);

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

  async function send() {
    if (!body || isWaiting) return;
    // The next comment starts with the team again.
    setChosen(undefined);
    const own = form.current;
    const value = { body, audience, parentId: thread?.id };
    const isDone = await comment.save({ field: "comment", value });
    // A reply needs its text field only once.
    if (thread && isDone && (own?.contains(document.activeElement) || hasNoFocus())) onLeave();
  }

  function discard() {
    comment.discard();
    onLeave();
  }

  const label = thread ? "Write a reply" : "Add a comment";

  return (
    <form
      ref={form}
      className="text-form"
      data-audience={audience}
      onFocus={onFocus}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Editor
        ref={field}
        label={label}
        placeholder={label}
        value={comment.document}
        onChange={(document) => comment.change({ ...withText(document), audience })}
        people={people}
        pictures={pictures}
        onSend={send}
        onCancel={onLeave}
        onBlur={comment.flush}
        isReadOnly={!comment.isRead}
      >
        {comment.error !== undefined && <p role="alert">{comment.error}</p>}
        {hasCustomers === null && (
          <p className="muted">If this project has customers, only your team will see this.</p>
        )}
        {audience && isForTeam && <p className="muted">Only your team can read this.</p>}
        {audience && !isForTeam && (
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
        <button disabled={!body || isWaiting}>
          {thread ? "Reply" : "Comment"} <kbd>{actionKey(ACTIONS.send)}</kbd>
        </button>
        {thread && (
          <button type="button" onClick={discard}>
            {comment.isChanged ? "Discard" : "Cancel"}
          </button>
        )}
      </Editor>
    </form>
  );
}
