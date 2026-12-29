import { useState, type RefObject } from "react";
import type { IssueDetails } from "../backend";
import { isBlank } from "../editor/document";
import { Editor, type EditorHandle, type People } from "../editor/Editor";
import { ACTIONS, actionKey, useActions } from "../shared/actions";
import { RichText } from "../shared/RichText";
import { hasSelection, Unsaved } from "./TextField";
import { useText, withText } from "./useText";

interface Props {
  details: IssueDetails;
  people: People;
  isLoading: boolean;
  isEditing: boolean;
  onEdit: () => void;
  /** Closes the text field and gives the focus back to the page. */
  onLeave: () => void;
  field: RefObject<EditorHandle | null>;
}

/** An outdated description must not be edited, because nobody has seen the latest one. */
export const isCurrent = ({ detailsFrom, updated }: IssueDetails) => detailsFrom === updated;

export function Description(props: Props) {
  const { details, people, isLoading, isEditing, onEdit, onLeave, field } = props;
  const actions = useActions();
  const [clicked, setClicked] = useState<{ x: number; y: number }>();
  const description = useText(details.id, "description", {
    ...withText(details.description),
    before: { field: "description", value: details.description },
  });

  function leave() {
    setClicked(undefined);
    onLeave();
  }

  async function save() {
    const editor = field.current;
    const edit = { field: "description", value: description.document } as const;
    if (description.isChanged && !(await description.save(edit))) return;
    if (field.current === editor) leave();
  }

  if (isEditing && description.isRead) {
    return (
      <div className="text-form">
        <Editor
          ref={field}
          label="Description"
          value={description.document}
          onChange={(document) => description.change(withText(document))}
          people={people}
          onSend={save}
          onCancel={leave}
          onBlur={description.flush}
          takesFocus
          clicked={clicked}
          fallback={
            <p className="formatted muted">
              Fettle cannot edit this formatting yet.{" "}
              <button type="button" onClick={() => actions.run("openInJira", details)}>
                Edit in Jira
              </button>
            </p>
          }
        >
          {description.error !== undefined && <p role="alert">{description.error}</p>}
          <button type="button" onClick={save}>
            Save <kbd>{actionKey(ACTIONS.send)}</kbd>
          </button>
          <button type="button" onClick={leave}>
            Cancel <kbd>{actionKey(ACTIONS.close)}</kbd>
          </button>
        </Editor>
      </div>
    );
  }

  const canEdit = isCurrent(details);
  return (
    <>
      {description.isChanged && (
        <Unsaved text={description.text} onContinue={onEdit} onDiscard={description.discard} />
      )}
      {isEditing && description.error !== undefined && <p role="alert">{description.error}</p>}
      {details.description && !isBlank(details.description) ? (
        <div
          className={canEdit ? "rich-text editable" : "rich-text"}
          onClick={({ clientX: x, clientY: y }) => {
            if (!canEdit || hasSelection()) return;
            setClicked({ x, y });
            onEdit();
          }}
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
    </>
  );
}
