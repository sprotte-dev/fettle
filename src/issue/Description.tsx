import { useState, type ReactNode, type RefObject } from "react";
import type { DraftField, Edit, IssueDetails } from "../backend";
import { isBlank } from "../editor/document";
import { Editor, type EditorHandle, type People } from "../editor/Editor";
import { ACTIONS, actionKey, useActions } from "../shared/actions";
import { RichText, type AdfNode } from "../shared/RichText";
import { hasSelection, Unsaved } from "./TextField";
import { usePictures } from "./usePictures";
import { useText, withText } from "./useText";

interface Props {
  details: IssueDetails;
  people: People;
  isEditing: boolean;
  onEdit: () => void;
  /** Closes the text field and gives the focus back to the page. */
  onLeave: () => void;
  field: RefObject<EditorHandle | null>;
}

interface LongTextProps extends Props {
  /** What the text field is called. */
  label: string;
  draft: DraftField;
  text: AdfNode | null;
  toEdit: (text: AdfNode | null) => Edit;
  /** Whether a click on the text opens the editor. */
  canEdit: boolean;
  /** Set when it must not become empty. */
  isRequired?: boolean;
  /** Whether the user can put pictures into it. */
  takesPictures?: boolean;
  /** Shown instead of an empty text. */
  empty?: ReactNode;
}

/** An outdated text must not be edited, because nobody has seen the latest one. */
export const isCurrent = ({ detailsFrom, updated }: IssueDetails) => detailsFrom === updated;

export function Description({ isLoading, ...props }: Props & { isLoading: boolean }) {
  const { details, onEdit } = props;
  const canEdit = isCurrent(details);
  return (
    <LongText
      {...props}
      label="Description"
      draft="description"
      text={details.description}
      toEdit={(value) => ({ field: "description", value })}
      canEdit={canEdit}
      takesPictures
      empty={
        canEdit ? (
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
        )
      }
    />
  );
}

/** A text with formatting. A click on it opens the editor. */
export function LongText(props: LongTextProps) {
  const { details, people, isEditing, onEdit, onLeave, field, label, draft, toEdit, canEdit } =
    props;
  const { isRequired, takesPictures } = props;
  const actions = useActions();
  const [clicked, setClicked] = useState<{ x: number; y: number }>();
  const written = useText(details.id, draft, {
    ...withText(props.text),
    before: toEdit(props.text),
  });

  function leave() {
    setClicked(undefined);
    onLeave();
  }

  const hasPictures = takesPictures && isEditing;
  const { pictures, isWaiting } = usePictures(details, hasPictures ? written.document : null);
  const isRefused = isWaiting || (isRequired && isBlank(written.document));

  async function save() {
    if (isRefused) return;
    const editor = field.current;
    if (written.isChanged && !(await written.save(toEdit(written.document)))) return;
    if (field.current === editor) leave();
  }

  if (isEditing && written.isRead) {
    return (
      <div className="text-form">
        <Editor
          ref={field}
          label={label}
          value={written.document}
          onChange={(document) => written.change(withText(document))}
          people={people}
          pictures={hasPictures ? pictures : undefined}
          onSend={save}
          onCancel={leave}
          onBlur={written.flush}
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
          {written.error !== undefined && <p role="alert">{written.error}</p>}
          <button type="button" disabled={isRefused} onClick={save}>
            Save <kbd>{actionKey(ACTIONS.send)}</kbd>
          </button>
          <button type="button" onClick={leave}>
            Cancel <kbd>{actionKey(ACTIONS.close)}</kbd>
          </button>
        </Editor>
      </div>
    );
  }

  return (
    <>
      {written.isChanged && (
        <Unsaved text={written.text} onContinue={onEdit} onDiscard={written.discard} />
      )}
      {isEditing && written.error !== undefined && <p role="alert">{written.error}</p>}
      {props.text && !isBlank(props.text) ? (
        <div
          className={canEdit ? "rich-text editable" : "rich-text"}
          onClick={({ clientX: x, clientY: y }) => {
            if (!canEdit || hasSelection()) return;
            setClicked({ x, y });
            onEdit();
          }}
        >
          <RichText node={props.text} />
        </div>
      ) : (
        props.empty
      )}
    </>
  );
}
