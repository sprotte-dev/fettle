import { useState } from "react";
import type { FieldValue, FormField, Issue, NewStatus, Resolution, Transition } from "../backend";
import { ACTIONS, actionKey, isActionKey } from "./actions";
import { missingIn, REQUIRED, toSend, valueOf, withValue } from "./filled";
import { describe, filledText, LongText, OtherFieldPicker, PickerButton, Star } from "./FormFields";
import { isComposing } from "./keys";
import { Picker } from "./Picker";
import { resolutionChoice, useChoosing } from "./pickers";
import { Popover } from "./Popover";
import { Problem } from "./Problem";
import { saveEdit, useAccount } from "./saved";
import { optionsOf, peopleOf } from "./valuePickers";
import "./Sheet.css";
import "./StatusForm.css";

interface Props {
  issue: Issue;
  transition: Transition;
  /** What the user has filled in before. */
  given?: NewStatus;
  /** Runs once the change is safe. */
  onSaved?: () => Promise<unknown>;
  onClose: () => void;
}

const RESOLUTION = "resolution";

/** Asks for everything that Jira requires for a status, and then changes it. */
export function StatusForm({ issue, transition, given, onSaved, onClose }: Props) {
  const { to, resolutions } = transition;
  const account = useAccount();
  const { error, isBusy, run } = useChoosing(onClose);
  const [filled, setFilled] = useState(given?.fields ?? []);
  const [resolution, setResolution] = useState<Resolution | undefined>(given?.resolution);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [picker, setPicker] = useState<{ id: string; anchor: Element }>();
  // Nobody could reach the others any more, and they may hold a long text.
  const others = (given?.fields ?? [])
    .filter(({ id }) => !transition.fields.some((field) => field.id === id))
    .map(({ id, name, type }) => ({ id, name, type, isRequired: false }));
  const fields: FormField[] = [...transition.fields, ...others];
  const picked = fields.find(({ id }) => id === picker?.id);

  const forget = (id: string) => setProblems(({ [id]: _, ...others }) => others);

  function change(field: FormField, update: (value: FieldValue | undefined) => FieldValue | null) {
    setFilled((filled) => withValue(filled, field, update(valueOf(filled, field.id))));
    forget(field.id);
  }

  function save() {
    const sent = toSend(filled, fields);
    const missing = missingIn(sent, fields);
    if (resolutions.length > 0 && !resolution) missing[RESOLUTION] = REQUIRED;
    setProblems(missing);
    if (Object.keys(missing).length > 0) return;
    run(async () => {
      await saveEdit(account, issue.id, {
        field: "status",
        value: { ...to, resolution, fields: sent },
      });
      await onSaved?.();
    });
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

  return (
    <>
      <Popover
        label={`Change status of ${issue.key} to ${to.name}`}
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
          <h1>
            {issue.key} to {to.name}
          </h1>
          <p className="muted">Jira needs this for the new status.</p>
          {resolutions.length > 0 && row(RESOLUTION, "Resolution", resolution?.name)}
          {fields.map((field) => {
            const value = valueOf(filled, field.id);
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
                people={peopleOf(issue.id)}
                takesFocus={false}
                onChange={(value) => change(field, () => value)}
                onSend={save}
                onCancel={onClose}
              />
            );
          })}
          <Problem text={error} />
          <div className="buttons">
            <button type="button" disabled={isBusy} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="primary" aria-disabled={isBusy} onClick={save}>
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
            setResolution(resolution);
            forget(RESOLUTION);
            setPicker(undefined);
          }}
          {...pickerProps}
        />
      )}
      {pickerProps && picked && (
        <OtherFieldPicker
          field={picked}
          valueOf={({ id }) => valueOf(filled, id)}
          optionsOf={(field) => optionsOf(issue.id, field)}
          onChange={change}
          {...pickerProps}
        />
      )}
    </>
  );
}
