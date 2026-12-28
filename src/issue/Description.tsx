import type { KeyboardEvent, RefObject } from "react";
import type { IssueDetails } from "../backend";
import { ACTIONS, actionKey, isActionKey, useActions } from "../shared/actions";
import { isComposing } from "../shared/keys";
import { isPlain, toDocument, toText } from "../shared/plainText";
import { RichText } from "../shared/RichText";
import { hasSelection, TextField, Unsaved } from "./TextField";
import { useText } from "./useText";

interface Props {
  details: IssueDetails;
  isLoading: boolean;
  isEditing: boolean;
  onEdit: () => void;
  /** Closes the text field and gives the focus back to the page. */
  onLeave: () => void;
  field: RefObject<HTMLTextAreaElement | null>;
}

/** An outdated description must not be edited, because nobody has seen the latest one. */
export const isCurrent = ({ detailsFrom, updated }: IssueDetails) => detailsFrom === updated;

export function Description(props: Props) {
  const { details, isLoading, isEditing, onEdit, onLeave, field } = props;
  const actions = useActions();
  const text = toText(details.description);
  const description = useText(details.id, "description", {
    text,
    before: { field: "description", value: details.description },
  });

  async function save() {
    const value = toDocument(description.text.trimEnd());
    if (!description.isChanged || (await description.save({ field: "description", value }))) {
      onLeave();
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (isComposing(event.nativeEvent)) return;
    if (isActionKey(event, "send")) {
      event.preventDefault();
      save();
    } else if (isActionKey(event, "close")) {
      // Otherwise the window would close the issue.
      event.stopPropagation();
      onLeave();
    }
  }

  if (isEditing && description.isRead) {
    return (
      <div className="text-form">
        <TextField
          ref={field}
          rows={5}
          aria-label="Description"
          value={description.text}
          onChange={(event) => description.change(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={description.flush}
        />
        {description.error !== undefined && <p role="alert">{description.error}</p>}
        <button type="button" onClick={save}>
          Save <kbd>{actionKey(ACTIONS.send)}</kbd>
        </button>
        <button type="button" onClick={onLeave}>
          Cancel <kbd>{actionKey(ACTIONS.close)}</kbd>
        </button>
      </div>
    );
  }

  const hasFormatting = !isPlain(details.description);
  const canEdit = isCurrent(details) && !hasFormatting;
  return (
    <>
      {description.isChanged && (
        <Unsaved text={description.text} onContinue={onEdit} onDiscard={description.discard} />
      )}
      {isEditing && description.error !== undefined && <p role="alert">{description.error}</p>}
      {details.description && (text.trim() || hasFormatting) ? (
        <div
          className={canEdit ? "rich-text editable" : "rich-text"}
          onClick={() => canEdit && !hasSelection() && onEdit()}
        >
          <RichText node={details.description} />
        </div>
      ) : canEdit ? (
        <button type="button" className="add-text" onClick={onEdit}>
          Add a description <kbd>{actionKey(ACTIONS.description)}</kbd>
        </button>
      ) : details.detailsFrom !== null ? (
        <p className="muted">No description</p>
      ) : (
        isLoading && (
          <p className="muted" role="status">
            Loading
          </p>
        )
      )}
      {isCurrent(details) && hasFormatting && (
        <p className="formatted muted">
          Fettle cannot edit this formatting yet.{" "}
          <button type="button" onClick={() => actions.run("openInJira", details)}>
            Edit in Jira
          </button>
        </p>
      )}
    </>
  );
}
