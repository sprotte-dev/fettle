// Asks for what Jira requires for a status. The owner decides what becomes of the answers.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { FieldValue, FilledField, FormField, Resolution } from "../backend";
import type { People } from "../editor/Editor";
import { ACTIONS, actionKey, isActionKey } from "./actions";
import { missingIn, REQUIRED, toSend, valueOf, withValue } from "./filled";
import { describe, filledText, LongText, OtherFieldPicker, PickerButton, Star } from "./FormFields";
import { isComposing } from "./keys";
import { Picker } from "./Picker";
import { resolutionChoice } from "./pickers";
import { Popover } from "./Popover";
import { Problem } from "./Problem";
import type { OptionSource } from "./ValueInput";
import "./Sheet.css";
import "./AnswerForm.css";

/** What the user has filled in. */
export interface Filled {
  fields: FilledField[];
  resolution?: Resolution;
}

interface Props {
  label: string;
  title: string;
  /** Below the title. */
  children?: ReactNode;
  /** Empty when Jira asks for none. */
  resolutions: Resolution[];
  required: FormField[];
  optional: FormField[];
  filled: Filled;
  onChange: (update: (filled: Filled) => Filled) => void;
  people: People;
  optionsOf: (field: FormField) => OptionSource;
  error: string | undefined;
  isBusy: boolean;
  /** Only runs with everything that is required, and gets exactly what Jira should. */
  onSave: (answers: Filled) => void;
  /** Missing while there is nothing to discard. */
  onDiscard?: () => void;
  onClose: () => void;
}

const RESOLUTION = "resolution";

export function AnswerForm(props: Props) {
  const { resolutions, required, optional, filled, onChange, isBusy, onDiscard, onClose } = props;
  const [problems, setProblems] = useState<Record<string, string>>({});
  const optionalId = useId();
  const [picker, setPicker] = useState<{ id: string; anchor: Element }>();
  const fields = [...required, ...optional];
  const hasQuestions = resolutions.length + fields.length > 0;
  const saveButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // With nothing to fill in, Enter is enough.
    if (!hasQuestions) saveButton.current?.focus();
    // Only when it opens.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const picked = fields.find(({ id }) => id === picker?.id);

  const forget = (id: string) => setProblems(({ [id]: _, ...others }) => others);

  function change(field: FormField, update: (value: FieldValue | undefined) => FieldValue | null) {
    onChange(({ fields, resolution }) => ({
      fields: withValue(fields, field, update(valueOf(fields, field.id))),
      resolution,
    }));
    forget(field.id);
  }

  function save() {
    const { resolution } = filled;
    const sent = toSend(filled.fields, fields);
    const missing = missingIn(sent, fields);
    if (resolutions.length > 0 && !resolution) missing[RESOLUTION] = REQUIRED;
    setProblems(missing);
    if (Object.keys(missing).length === 0) props.onSave({ fields: sent, resolution });
  }

  const pickerProps = picker && { anchor: picker.anchor, onClose: () => setPicker(undefined) };

  const row = (id: string, name: string, value: string | undefined, isMissing = !value) => (
    <div className="answer" key={id}>
      <span className="muted">
        {name}
        {isMissing && <Star />}
      </span>
      <PickerButton
        className={value ? "set" : undefined}
        aria-label={describe(name, value, isMissing)}
        isLocked={isBusy}
        onOpen={(anchor) => setPicker({ id, anchor })}
      >
        {value ?? "Choose"}
      </PickerButton>
      <Problem text={problems[id]} />
    </div>
  );

  const input = (field: FormField) => {
    const value = valueOf(filled.fields, field.id);
    if (field.type !== "longText") {
      const text = filledText(value, field.type);
      return row(field.id, field.name, text, field.isRequired && !text);
    }
    return (
      <LongText
        key={field.id}
        field={field}
        value={value}
        isLocked={isBusy}
        problem={problems[field.id]}
        people={props.people}
        takesFocus={false}
        onChange={(value) => change(field, () => value)}
        onSend={save}
        onCancel={onClose}
      />
    );
  };

  return (
    <>
      <Popover
        label={props.label}
        className="sheet status-form"
        isForm
        onKeyDown={(event) => {
          if (isComposing(event.nativeEvent) || !isActionKey(event, "send")) return;
          event.preventDefault();
          event.stopPropagation();
          save();
        }}
        onClose={() => !isBusy && onClose()}
      >
        <div className="question">
          <h1>{props.title}</h1>
          {props.children}
          {(resolutions.length > 0 || required.length > 0) && (
            <p className="muted">Jira needs this for the new status.</p>
          )}
          {resolutions.length > 0 && row(RESOLUTION, "Resolution", filled.resolution?.name)}
          {required.map(input)}
          {optional.length > 0 && (
            <section className="optional" aria-labelledby={optionalId}>
              <h2 id={optionalId} className="muted">
                Optional
              </h2>
              {optional.map(input)}
            </section>
          )}
          <Problem text={props.error} />
          <div className="buttons">
            {onDiscard && (
              <button type="button" className="discard" disabled={isBusy} onClick={onDiscard}>
                Discard
              </button>
            )}
            <button type="button" disabled={isBusy} onClick={onClose}>
              Cancel
            </button>
            <button
              ref={saveButton}
              type="button"
              className="primary"
              aria-disabled={isBusy}
              onClick={save}
            >
              Change status <kbd>{actionKey(ACTIONS.send)}</kbd>
            </button>
          </div>
        </div>
      </Popover>

      {/* Next to the dialog, so that it does not get their keys. */}
      {pickerProps && picker.id === RESOLUTION && (
        <Picker
          label="Resolution"
          choices={resolutions.map(resolutionChoice)}
          empty=""
          onChoose={(resolution) => {
            onChange(({ fields }) => ({ fields, resolution }));
            forget(RESOLUTION);
            setPicker(undefined);
          }}
          {...pickerProps}
        />
      )}
      {pickerProps && picked && (
        <OtherFieldPicker
          field={picked}
          valueOf={({ id }) => valueOf(filled.fields, id)}
          optionsOf={props.optionsOf}
          onChange={change}
          {...pickerProps}
        />
      )}
    </>
  );
}
