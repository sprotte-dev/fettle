import { use, useMemo, useState } from "react";
import { changeIssue, type Audience, type Draft, type DraftField, type Edit } from "../backend";
import { after, isSame } from "../editor/document";
import { DraftsContext, isReply, useDraft } from "../shared/drafts";
import { toDocument, toText } from "../shared/plainText";
import type { AdfNode } from "../shared/RichText";
import { announce, saveAndShow, useAccount } from "../shared/saved";

interface Written {
  text: string;
  /** For the description and comments, whose text is only for showing it in one line. */
  document?: AdfNode | null;
  audience?: Audience;
}

const isEqual = (a: Written, b: Written) =>
  a.document === undefined || b.document === undefined
    ? a.text === b.text
    : isSame(a.document, b.document);

export const withText = (document: AdfNode | null) => ({ text: toText(document), document });

/**
 * A text of an issue while the user writes it. Every change is kept as a draft until it is saved.
 * `current` is what the issue contains now, also as an edit. Give the component another key for
 * another issue.
 */
export function useText(
  issueId: string,
  field: DraftField,
  current: Written & { before: Edit | null },
) {
  const account = useAccount();
  const drafts = use(DraftsContext);
  const { draft, error: draftError } = useDraft(issueId, field);
  const [saveError, setSaveError] = useState<string>();
  const isComment = field === "comment" || isReply(field);
  const written = useMemo(() => (draft ? complete(field, draft) : draft), [field, draft]);
  const { text, document, audience } = written ?? current;

  function change(next: Written) {
    setSaveError(undefined);
    // Someone else may change the field while the user types. The first value decides.
    const before = draft ? draft.before : current.before;
    drafts.change(issueId, field, isEqual(next, current) ? null : { ...next, before });
  }

  /** Keeps only what the user has typed since `sent`. Returns whether that is nothing. */
  function settle(sent: Edit) {
    const left = drafts.state(issueId, field).draft;
    const rest = left && whatIsNew({ text, document }, complete(field, left));
    const before = isComment ? null : sent;
    drafts.change(issueId, field, rest ? { ...rest, before } : null);
    return !rest;
  }

  /**
   * Resolves to whether the text is done. Otherwise it could not be saved, or the user has gone on
   * typing meanwhile.
   */
  const save = (edit: Edit) =>
    drafts.send(issueId, field, async () => {
      try {
        const send = () => changeIssue(account, issueId, edit, draft?.before ?? undefined);
        if (isComment) {
          await send();
          setSaveError(undefined);
          // The field is free for the next one at once.
          void announce(account, "all");
          return settle(edit);
        }
        // Before the page shows the new text, the old one would flash up.
        await saveAndShow(account, [issueId], send);
        setSaveError(undefined);
        void drafts.follow(issueId, edit);
        return settle(edit);
      } catch (error) {
        setSaveError(String(error));
        return false;
      }
    });

  /** What follows a comment is the next comment. */
  function whatIsNew(sent: Written, left: Written): Written | null {
    if (isEqual(sent, left)) return null;
    if (!isComment) return left;
    const rest = after(sent.document ?? null, left.document ?? null);
    return rest && withText(rest);
  }

  return {
    /** Before the draft is read, typing would replace it. */
    isRead: draft !== undefined,
    isChanged: Boolean(draft),
    text,
    document: document ?? null,
    audience,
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

/** Older versions of Fettle have saved only the text. */
const complete = (field: DraftField, draft: Draft): Draft =>
  field === "summary" ? draft : { ...draft, document: draft.document ?? toDocument(draft.text) };
