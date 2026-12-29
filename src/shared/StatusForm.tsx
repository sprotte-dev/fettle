import { use, useEffect, useState } from "react";
import type {
  Draft,
  Edit,
  FieldValue,
  FilledField,
  FormField,
  Issue,
  NewStatus,
  Resolution,
  Transition,
} from "../backend";
import { ACTIONS, actionKey, isActionKey } from "./actions";
import { DraftsContext, statusForm, useDraft } from "./drafts";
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

/** What the user has filled in. */
interface Filled {
  fields: FilledField[];
  resolution?: Resolution;
}

/**
 * Asks for everything that Jira requires for a status, and then changes it. What is filled in stays
 * as a draft until then.
 */
export function StatusForm(props: Props) {
  const { draft, error } = useDraft(props.issue.id, statusForm(props.transition.to.id));
  const isRead = draft !== undefined;
  if (!isRead && !error) return null;
  // Another try can still find a draft. Going on without it would replace it.
  return <Form key={String(isRead)} {...props} draft={draft} draftError={error} />;
}

/** The draft without what Jira does not ask for any more. */
function continued({ status, before }: Draft, { transition, given }: Props): Filled {
  const { fields = [], resolution } = status ?? {};
  const old = given?.fields ?? [];
  const isAsked = ({ id, type }: FilledField) =>
    [...transition.fields, ...old].some((field) => field.id === id && field.type === type);
  const isOffered = [...transition.resolutions, given?.resolution].some(
    (offered) => offered && offered.id === resolution?.id,
  );
  const filled = {
    fields: fields.filter(isAsked),
    resolution: isOffered ? resolution : undefined,
  };
  if (!given || isSame(before, startedWith(given))) return filled;
  // It is from before the rejected change, whose values would get lost.
  return {
    fields: [...old.filter(({ id }) => !valueOf(filled.fields, id)), ...filled.fields],
    resolution: filled.resolution ?? given.resolution,
  };
}

const asFilled = (given?: NewStatus): Filled => ({
  fields: given?.fields ?? [],
  resolution: given?.resolution,
});

const startedWith = (given: NewStatus | undefined): Edit | null =>
  given ? { field: "status", value: given } : null;

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const notKept = (draft: Draft | null | undefined, error: string) =>
  draft === undefined
    ? `Fettle cannot check for an unfinished form: ${error}`
    : `This is not saved yet: ${error}`;

interface FormProps extends Props {
  /** `undefined` when it could not be read. */
  draft: Draft | null | undefined;
  draftError: string | undefined;
}

function Form({ draft, draftError, ...props }: FormProps) {
  const { issue, transition, given, onSaved, onClose } = props;
  const { to, resolutions } = transition;
  const account = useAccount();
  const { error, isBusy, run } = useChoosing(onClose);
  const drafts = use(DraftsContext);
  const [first] = useState(() => (draft ? continued(draft, props) : asFilled(given)));
  const [filled, setFilled] = useState(first);
  const { resolution } = filled;
  const isChanged = !isSame(filled, asFilled(given));
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [picker, setPicker] = useState<{ id: string; anchor: Element }>();
  // Nobody could reach the others any more, and they may hold a long text.
  const others = (given?.fields ?? [])
    .filter(({ id }) => !transition.fields.some((field) => field.id === id))
    .map(({ id, name, type }) => ({ id, name, type, isRequired: false }));
  const fields: FormField[] = [...transition.fields, ...others];
  const picked = fields.find(({ id }) => id === picker?.id);

  useEffect(() => {
    if (filled === first) return;
    const status = { ...to, ...filled };
    const next = isChanged ? { text: "", status, before: startedWith(given) } : null;
    drafts.change(issue.id, statusForm(to.id), next);
  }, [filled]);

  function discard() {
    drafts.change(issue.id, statusForm(to.id), null);
    onClose();
  }

  const forget = (id: string) => setProblems(({ [id]: _, ...others }) => others);

  function change(field: FormField, update: (value: FieldValue | undefined) => FieldValue | null) {
    setFilled(({ fields, resolution }) => ({
      fields: withValue(fields, field, update(valueOf(fields, field.id))),
      resolution,
    }));
    forget(field.id);
  }

  function save() {
    const sent = toSend(filled.fields, fields);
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
                people={peopleOf(issue.id)}
                takesFocus={false}
                onChange={(value) => change(field, () => value)}
                onSend={save}
                onCancel={onClose}
              />
            );
          })}
          <Problem text={error ?? (draftError && notKept(draft, draftError))} />
          <div className="buttons">
            {isChanged && (
              <button type="button" className="discard" disabled={isBusy} onClick={discard}>
                Discard
              </button>
            )}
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
            setFilled(({ fields }) => ({ fields, resolution }));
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
          optionsOf={(field) => optionsOf(issue.id, field)}
          onChange={change}
          {...pickerProps}
        />
      )}
    </>
  );
}
