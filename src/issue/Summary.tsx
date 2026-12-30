import type { KeyboardEvent, RefObject } from "react";
import type { Issue } from "../backend";
import { isActionKey } from "../shared/actions";
import { isComposing } from "../shared/keys";
import { tip } from "../shared/Tooltip";
import { hasSelection, TextField, Unsaved } from "./TextField";
import { useText } from "./useText";

/** Jira does not accept more. */
const LONGEST = 255;

interface Props {
  issue: Issue;
  isEditing: boolean;
  onEdit: () => void;
  /** Closes the text field. */
  onClose: () => void;
  /** Also gives the focus back to the page. */
  onLeave: () => void;
  field: RefObject<HTMLTextAreaElement | null>;
}

/** The title of the page, which turns into a text field in the same place. */
export function Summary({ issue, isEditing, onEdit, onClose, onLeave, field }: Props) {
  const summary = useText(issue.id, "summary", {
    text: issue.summary,
    before: { field: "summary", value: issue.summary },
  });

  async function save() {
    const value = summary.text.trim();
    if (!value) return summary.setError("The summary cannot be empty.");
    if (value.length > LONGEST) {
      return summary.setError(`Jira allows ${LONGEST} characters, this has ${value.length}.`);
    }
    const editor = field.current;
    if (summary.isChanged && !(await summary.save({ field: "summary", value }))) return;
    if (field.current === editor) onLeave();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (isComposing(event.nativeEvent)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    } else if (isActionKey(event, "close")) {
      // Otherwise the window would close the issue.
      event.stopPropagation();
      onLeave();
    }
  }

  if (!isEditing || !summary.isRead) {
    return (
      <>
        <h1 {...tip("Edit summary", "summary")} onClick={() => hasSelection() || onEdit()}>
          {issue.summary}
        </h1>
        {summary.isChanged && (
          <Unsaved text={summary.text} onContinue={onEdit} onDiscard={summary.discard} />
        )}
        {isEditing && summary.error !== undefined && <p role="alert">{summary.error}</p>}
      </>
    );
  }
  return (
    <>
      <TextField
        ref={field}
        className="summary-field"
        rows={1}
        aria-label="Summary"
        value={summary.text}
        onChange={({ target }) => summary.change({ text: target.value.replace(/\s*\n\s*/g, " ") })}
        onKeyDown={onKeyDown}
        onBlur={({ target }) => {
          void summary.flush();
          // The field also loses the focus together with the window, but gets it back.
          if (!summary.isChanged && document.activeElement !== target) onClose();
        }}
      />
      {summary.error !== undefined && <p role="alert">{summary.error}</p>}
    </>
  );
}
