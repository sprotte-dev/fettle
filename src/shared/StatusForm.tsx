import { use, useEffect, useState, useSyncExternalStore } from "react";
import {
  readIssue,
  type Draft,
  type Edit,
  type FilledField,
  type FormField,
  type Issue,
  type IssueDetails,
  type NewStatus,
  type Resolution,
  type Transition,
} from "../backend";
import { AnswerForm, type Filled } from "./AnswerForm";
import { DraftsContext, statusForm, type DraftState } from "./drafts";
import { savedValue, valueOf } from "./filled";
import { useChoosing } from "./pickers";
import { saveEdit, useAccount } from "./saved";
import { optionsOf, peopleOf } from "./valuePickers";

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

interface Opened extends DraftState {
  /** The issue at that time. `undefined` when it cannot be read. */
  saved?: IssueDetails | null;
}

/**
 * Asks for everything that Jira requires for a status, offers the optional fields, and then changes
 * it. What is filled in stays as a draft until then.
 */
export function StatusForm(props: Props) {
  const account = useAccount();
  const drafts = use(DraftsContext);
  const issueId = props.issue.id;
  const field = statusForm(props.transition.to.id);
  /** When the form opens. Later on, it only repeats what is in the form. */
  const [kept, setKept] = useState<Opened>();
  useEffect(() => {
    void Promise.all([
      readIssue(account, issueId).catch(() => undefined),
      drafts.read(issueId, field),
    ]).then(([saved]) => setKept({ ...drafts.state(issueId, field), saved }));
    return () => {
      void drafts.flush();
    };
  }, [account, drafts, issueId, field]);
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
  const isChanged = asText(filled) !== asText(start);
  const saveError = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.state(issue.id, statusForm(to.id)).error,
  );
  // Nobody could reach the others any more, and they may hold a long text.
  const rejected = given?.fields ?? [];
  const others = [...rejected, ...first.fields.filter(({ id }) => !valueOf(rejected, id))]
    .filter(({ id }) => !askedBy(transition).some((field) => field.id === id))
    .map(({ id, name, type }) => ({ id, name, type, isRequired: false }));
  const optional: FormField[] = [...(transition.optional ?? []), ...others];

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

  function save({ fields, resolution }: Filled) {
    void run(async () => {
      const edit: Edit = { field: "status", value: { ...to, resolution, fields } };
      await saveEdit(account, issue.id, edit, { field: "status", value: base });
      await onSaved?.();
    });
  }

  const notKept = isReadable
    ? saveError && `This is not saved yet: ${saveError}`
    : `Fettle cannot save this form until you change the status: ${kept.error}`;

  return (
    <AnswerForm
      label={`Change status of ${issue.key} to ${to.name}`}
      title={`${issue.key} to ${to.name}`}
      resolutions={resolutions}
      required={transition.fields}
      optional={optional}
      filled={filled}
      onChange={setFilled}
      people={peopleOf(account, issue.id)}
      optionsOf={(field) => optionsOf(account, issue.id, field)}
      error={error ?? notKept}
      isBusy={isBusy}
      onSave={save}
      onDiscard={isChanged ? discard : undefined}
      onClose={onClose}
    />
  );
}
