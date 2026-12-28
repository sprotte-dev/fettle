import { use, useState } from "react";
import { changeIssue, type DraftField, type Edit } from "../backend";
import { DraftsContext, useDraft } from "../shared/drafts";
import { announce } from "../shared/saved";

/**
 * A text of an issue while the user writes it. Every change is kept as a draft until it is saved.
 * `current` is what the issue contains now, as text and as an edit. Give the component another key
 * for another issue.
 */
export function useText(
  issueId: string,
  field: DraftField,
  current: { text: string; before: Edit | null },
) {
  const drafts = use(DraftsContext);
  const { draft, error: draftError } = useDraft(issueId, field);
  const [saveError, setSaveError] = useState<string>();
  const text = draft?.text ?? current.text;

  function change(text: string) {
    setSaveError(undefined);
    // Someone else may change the field while the user types. The first value decides.
    const before = draft ? draft.before : current.before;
    drafts.change(issueId, field, text === current.text ? null : { text, before });
  }

  /** Keeps only what the user has typed since `sent`. Returns whether that is nothing. */
  function settle(sent: Edit) {
    const left = drafts.state(issueId, field).draft?.text ?? "";
    // What follows a comment is the next comment.
    const isNext = field === "comment" && left.startsWith(text);
    const rest = left === text ? "" : isNext ? left.slice(text.length) : left;
    const before = field === "comment" ? null : sent;
    drafts.change(issueId, field, rest ? { text: rest, before } : null);
    return !rest;
  }

  /**
   * Resolves to whether the text is done. Otherwise it could not be saved, or the user has gone on
   * typing meanwhile.
   */
  const save = (edit: Edit) =>
    drafts.send(issueId, field, async () => {
      try {
        await changeIssue(issueId, edit, draft?.before ?? undefined);
        setSaveError(undefined);
        if (field === "comment") {
          // The field is free for the next one at once.
          announce("all");
          return settle(edit);
        }
        // Before the page shows the new text, the old one would flash up.
        await announce("all");
        return settle(edit);
      } catch (error) {
        setSaveError(String(error));
        return false;
      }
    });

  return {
    /** Before the draft is read, typing would replace it. */
    isRead: draft !== undefined,
    isChanged: Boolean(draft),
    text,
    error:
      saveError ??
      (draftError &&
        (draft === undefined
          ? `Fettle cannot check for an unfinished text: ${draftError}`
          : `This text is not saved yet: ${draftError}`)),
    change,
    save,
    setError: setSaveError,
    discard() {
      setSaveError(undefined);
      drafts.change(issueId, field, null);
    },
    /** Saves the draft without waiting for a pause. */
    flush: () => drafts.flush(),
  };
}
