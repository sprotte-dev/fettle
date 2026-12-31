import { use, useEffect, useId, useState, useSyncExternalStore } from "react";
import {
  readIssue,
  type Draft,
  type Edit,
  type FieldValue,
  type FilledField,
  type FormField,
  type Issue,
  type IssueDetails,
  type NewStatus,
  type Resolution,
  type Transition,
} from "../backend";
import { ACTIONS, actionKey, isActionKey } from "./actions";
import { DraftsContext, statusForm, type DraftState } from "./drafts";
import { missingIn, REQUIRED, savedValue, toSend, valueOf, withValue } from "./filled";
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
  /** As it was on the screen when the user began to choose. */
  issue: Issue;
  transition: Transition;
  /** What the user has filled in before. */
  given?: NewStatus;
  /** What the user knew about the issue then. */
  before?: Edit | null;
  /** What the user has just chosen. */
  chosen?: Resolution;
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

interface Opened extends DraftState {
  /** The issue at that time. `undefined` when it cannot be read. */
  saved?: IssueDetails | null;
}

/**
 * Asks for everything that Jira requires for a status, offers the optional fields, and then changes
 * it. What is filled in stays as a draft until then.
 */
export function StatusForm(props: Props) {
  const drafts = use(DraftsContext);
  const issueId = props.issue.id;
  const field = statusForm(props.transition.to.id);
  /** When the form opens. Later on, it only repeats what is in the form. */
  const [kept, setKept] = useState<Opened>();
  useEffect(() => {
    void Promise.all([readIssue(issueId).catch(() => undefined), drafts.read(issueId, field)]).then(
      ([saved]) => setKept({ ...drafts.state(issueId, field), saved }),
    );
    return () => {
      void drafts.flush();
    };
  }, [drafts, issueId, field]);
  return kept && <Form {...props} kept={kept} />;
}

const askedBy = ({ fields, optional }: Transition) => [...fields, ...(optional ?? [])];

/**
 * Without what Jira does not ask for any more. The fields of a rejected change stay, and those that
 * someone else can have filled in meanwhile: otherwise the value of the user would silently get lost.
 */
function stillAsked({ fields = [], resolution }: Partial<Filled>, props: FormProps): Filled {
  const { transition, given } = props;
  const { saved } = props.kept;
  // Jira decides about the type, as long as it asks for the field.
  const known = [...askedBy(transition), ...(given?.fields ?? [])];
  const isCurrent = saved?.content?.fields && saved.detailsFrom === saved.updated;
  const isAsked = ({ id, type }: FilledField) => {
    const field = known.find((field) => field.id === id);
    return field ? field.type === type : !isCurrent || savedValue(saved, id) !== null;
  };
  return {
    fields: fields.filter(isAsked),
    resolution: transition.resolutions.find(({ id }) => id === resolution?.id),
  };
}

/** Whether the draft began with the same rejected change, or with none. */
const isContinued = ({ before }: Draft, given: NewStatus | undefined) =>
  !given || JSON.stringify(before) === JSON.stringify(startedWith(given));

function continued(draft: Draft, start: Filled, props: FormProps): Filled {
  const filled = stillAsked(draft.status ?? {}, props);
  if (isContinued(draft, props.given)) return filled;
  // It was filled in after the rejected change, but without its values. They would get lost.
  return {
    fields: [...start.fields.filter(({ id }) => !valueOf(filled.fields, id)), ...filled.fields],
    resolution: filled.resolution ?? start.resolution,
  };
}

/**
 * What the user knows about the issue, so that nobody's change is replaced unnoticed. The status is
 * the one that the user has just seen, but the form does not show what others have filled in since
 * it was first opened. Jira only asks for empty fields.
 */
function baseOf(props: FormProps): NewStatus {
  const { issue, given, before } = props;
  const { draft } = props.kept;
  const { fields = [], ...status }: NewStatus =
    before?.field === "status" ? before.value : issue.status;
  if (draft && isContinued(draft, given)) return { ...status, fields: draft.base ?? fields };
  // Each field comes from where `continued` takes its value. The other one can be out of date.
  const own = draft?.base ? stillAsked(draft.status ?? {}, props).fields : [];
  const isOwn = ({ id }: FilledField) => !!valueOf(own, id);
  const isGiven = ({ id }: FilledField) => !!valueOf(given?.fields ?? [], id);
  return {
    ...status,
    fields: [
      ...fields.filter((field) => isGiven(field) && !isOwn(field)),
      ...(draft?.base ?? []).filter(isOwn),
    ],
  };
}

const startedWith = (given: NewStatus | undefined): Edit | null =>
  given ? { field: "status", value: given } : null;

/** The order of the fields is the one in which they were filled in. */
const asText = ({ fields, resolution }: Filled) =>
  JSON.stringify([fields.toSorted((a, b) => a.id.localeCompare(b.id)), resolution]);

interface FormProps extends Props {
  kept: Opened;
}

function Form(props: FormProps) {
  const { issue, transition, given, chosen, kept, onSaved, onClose } = props;
  const { to, resolutions } = transition;
  const account = useAccount();
  const { error, isBusy, run } = useChoosing(onClose);
  const drafts = use(DraftsContext);
  const { draft } = kept;
  const isReadable = draft !== undefined;
  const [start] = useState(() => stillAsked(given ?? {}, props));
  const [first] = useState(() => {
    const first = draft ? continued(draft, start, props) : start;
    return chosen ? { ...first, resolution: chosen } : first;
  });
  const [base] = useState(() => baseOf(props));
  const [filled, setFilled] = useState(first);
  const { resolution } = filled;
  const isChanged = asText(filled) !== asText(start);
  const saveError = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.state(issue.id, statusForm(to.id)).error,
  );
  const [problems, setProblems] = useState<Record<string, string>>({});
  const optionalId = useId();
  const [picker, setPicker] = useState<{ id: string; anchor: Element }>();
  // Nobody could reach the others any more, and they may hold a long text.
  const rejected = given?.fields ?? [];
  const others = [...rejected, ...first.fields.filter(({ id }) => !valueOf(rejected, id))]
    .filter(({ id }) => !askedBy(transition).some((field) => field.id === id))
    .map(({ id, name, type }) => ({ id, name, type, isRequired: false }));
  const optional: FormField[] = [...(transition.optional ?? []), ...others];
  const fields = [...transition.fields, ...optional];
  const picked = fields.find(({ id }) => id === picker?.id);

  useEffect(() => {
    // One that nobody has seen must not be replaced.
    if (filled === first || !isReadable) return;
    const status = { ...to, ...filled };
    const next = isChanged
      ? { text: "", status, base: base.fields, before: startedWith(given) }
      : null;
    drafts.change(issue.id, statusForm(to.id), next);
    // Only what the user does counts as input, not a new version of the issue.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [filled]);

  function discard() {
    if (isReadable) drafts.change(issue.id, statusForm(to.id), null);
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
    void run(async () => {
      const edit: Edit = { field: "status", value: { ...to, resolution, fields: sent } };
      await saveEdit(account, issue.id, edit, { field: "status", value: base });
      await onSaved?.();
    });
  }

  const notKept = isReadable
    ? saveError && `This is not saved yet: ${saveError}`
    : `Fettle cannot save this form until you change the status: ${kept.error}`;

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
        people={peopleOf(issue.id)}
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
          {(resolutions.length > 0 || transition.fields.length > 0) && (
            <p className="muted">Jira needs this for the new status.</p>
          )}
          {resolutions.length > 0 && row(RESOLUTION, "Resolution", resolution?.name)}
          {transition.fields.map(input)}
          {optional.length > 0 && (
            <section className="optional" aria-labelledby={optionalId}>
              <h2 id={optionalId} className="muted">
                Optional
              </h2>
              {optional.map(input)}
            </section>
          )}
          <Problem text={error ?? notKept} />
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
