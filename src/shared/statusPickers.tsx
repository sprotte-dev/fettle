// Changes the status of an issue, together with everything that Jira asks for.
import { use, useState, type ComponentProps } from "react";
import {
  loadIssue,
  openInJira,
  readIssue,
  type Edit,
  type Issue,
  type NewStatus,
  type Resolution,
  type Transition,
} from "../backend";
import { DraftsContext, statusForm, type Drafts } from "./drafts";
import { Picker } from "./Picker";
import { resolutionChoice, useChoices, useChoosing, type PickerProps } from "./pickers";
import { saveEdit, useAccount } from "./saved";
import { StatusForm } from "./StatusForm";
import { StatusIcon } from "./StatusIcon";

interface StatusProps extends PickerProps {
  /** Leaves out all other statuses. */
  statusIds?: string[];
}

/** Asks for everything that Jira requires for the status as well. */
export function StatusPicker(props: StatusProps) {
  const { issue, anchor, onClose, statusIds } = props;
  const [chosen, setChosen] = useState<{ transition: Transition; withMore: boolean }>();
  const drafts = use(DraftsContext);
  const account = useAccount();
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  const loaded = useChoices(async () => {
    const transitions = await allowedTransitions(account, issue.id);
    return transitions
      .filter(({ to }) => to.id !== issue.status.id && (statusIds?.includes(to.id) ?? true))
      .map((transition) => ({
        id: transition.to.id,
        label: transition.to.name,
        icon: <StatusIcon status={transition.to} />,
        hint: transition.needsInput ? "Opens in Jira" : undefined,
        hasMore: mayHaveMore(transition),
        value: transition,
      }));
  });

  async function choose(transition: Transition, withMore: boolean, isOpen: () => boolean) {
    const known = await completeTransition(account, issue.id, transition, withMore);
    const mustAsk = await needsAnswers(drafts, issue.id, known);
    if (!isOpen()) return;
    if (known.needsInput || !(mustAsk || withMore)) return applyTransition(account, issue, known);
    if (!mustAsk && !known.optional?.length) {
      throw `There is nothing to fill in for ${known.to.name}.`;
    }
    setChosen({ transition: known, withMore });
    return "stay";
  }

  if (chosen) return <TransitionQuestions {...props} {...chosen} />;
  return (
    <Picker
      label={`Change status of ${issue.key}`}
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error ?? error}
      empty="Jira allows no other status for this issue"
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(transition) => run((isOpen) => choose(transition, false, isOpen))}
      onMore={(transition) => run((isOpen) => choose(transition, true, isOpen))}
      onClose={onClose}
    />
  );
}

/**
 * Asks Jira what it wants to know for the transition, if that is still unknown. Unknown optional
 * fields only matter for `withMore`.
 */
export async function completeTransition(
  account: string,
  issueId: string,
  transition: Transition,
  withMore = false,
) {
  const isComplete = !withMore || transition.optional !== null;
  if (!transition.hasUnknownForm && isComplete) return transition;
  const transitions = await loadTransitions(account, issueId);
  const known = transitions.find(({ to }) => to.id === transition.to.id);
  if (!known) throw "Jira does not allow this status any more.";
  return known;
}

/** Whether the user has to fill in something first, see `TransitionQuestions`. */
export const hasQuestions = ({ needsInput, resolutions, fields }: Transition) =>
  !needsInput && resolutions.length + fields.length > 0;

/** Whether there can be fields that the user only sees on request. */
const mayHaveMore = ({ needsInput, fields, optional, hasUnknownForm }: Transition) =>
  !needsInput && (!optional || (fields.length === 0 && (hasUnknownForm || optional.length > 0)));

/**
 * Whether the user has to see the questions before the status changes. An unfinished form counts as
 * well, because it would get lost.
 */
export async function needsAnswers(drafts: Drafts, issueId: string, transition: Transition) {
  if (transition.needsInput) return false;
  await drafts.read(issueId, statusForm(transition.to.id));
  return hasQuestions(transition) || isUnfinished(drafts, issueId, transition);
}

/**
 * Only knows it once the draft is read. One that cannot be read counts, and the form says so. Its
 * fields count even if Jira asks for none, because someone else can have filled them in.
 */
function isUnfinished(drafts: Drafts, issueId: string, { to, optional }: Transition) {
  const { draft } = drafts.state(issueId, statusForm(to.id));
  if (!draft) return draft === undefined;
  return !!optional?.length || !!draft.status?.fields?.length;
}

/** Changes the status, or opens Jira when it needs to know more. */
export const applyTransition = (account: string, issue: Issue, { to, needsInput }: Transition) =>
  needsInput
    ? openInJira(account, issue.id)
    : saveEdit(account, issue.id, { field: "status", value: to }, statusOf(issue));

const statusOf = ({ status }: Issue): Edit => ({ field: "status", value: status });

interface QuestionProps extends PickerProps {
  transition: Transition;
  /** What the user has filled in before. */
  given?: NewStatus;
  /** What the user knew about the issue then. */
  before?: Edit | null;
  /** Runs once the change is safe. */
  onSaved?: () => Promise<unknown>;
}

/**
 * Changes the status together with what Jira asks for. A resolution alone is quicker to choose
 * without the form, so the optional fields only come with it when the user wants them.
 */
export function TransitionQuestions({
  withMore = false,
  ...props
}: QuestionProps & { withMore?: boolean }) {
  const { issue, transition, given } = props;
  const drafts = use(DraftsContext);
  // Sending removes the draft, and the form has to stay until then.
  const [needsForm] = useState(
    () =>
      withMore ||
      transition.fields.length > 0 ||
      !!given?.fields?.length ||
      isUnfinished(drafts, issue.id, transition),
  );
  const [resolution, setResolution] = useState<Resolution>();
  return needsForm || resolution ? (
    <StatusForm {...props} chosen={resolution} />
  ) : (
    <ResolutionQuestion {...props} onMore={setResolution} />
  );
}

function ResolutionQuestion({
  issue,
  before,
  transition: { to, resolutions, optional },
  anchor,
  onSaved,
  onMore,
  onClose,
}: QuestionProps & { onMore: (resolution: Resolution) => void }) {
  const account = useAccount();
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  return (
    <ResolutionPicker
      label={`Resolution for ${to.name}`}
      anchor={anchor}
      resolutions={resolutions}
      onMore={optional?.length ? onMore : undefined}
      error={error}
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(resolution) =>
        run(async () => {
          const edit: Edit = { field: "status", value: { ...to, resolution } };
          await saveEdit(account, issue.id, edit, before ?? statusOf(issue));
          await onSaved?.();
        })
      }
      onClose={onClose}
    />
  );
}

type ResolutionProps = Omit<ComponentProps<typeof Picker<Resolution>>, "choices" | "empty"> & {
  resolutions: Resolution[];
};

export const ResolutionPicker = ({ resolutions, ...props }: ResolutionProps) => (
  <Picker
    {...props}
    choices={resolutions.map((resolution) => ({
      ...resolutionChoice(resolution),
      hasMore: props.onMore !== undefined,
    }))}
    empty=""
  />
);

/** The way to a status with everything it requires. Asks Jira when that is not known yet. */
export async function findTransition(account: string, issueId: string, statusId: string) {
  const find = (transitions: Transition[] | null) =>
    transitions?.find(({ to }) => to.id === statusId);
  const known = find(await readTransitions(account, issueId));
  return known && hasQuestions(known) ? known : find(await loadTransitions(account, issueId));
}

/** The status changes Jira allows. Loads them when they are missing. */
export const allowedTransitions = async (account: string, id: string) =>
  (await readTransitions(account, id)) ?? (await loadTransitions(account, id));

/** `null` when Fettle has not loaded them. */
const readTransitions = async (account: string, id: string) =>
  (await readIssue(account, id))?.transitions ?? null;

/** Throws texts like the backend does, because the picker shows them as they are. */
async function loadTransitions(account: string, id: string) {
  await loadIssue(account, id);
  const transitions = await readTransitions(account, id);
  if (!transitions) throw "The possible statuses of this issue are not loaded yet.";
  return transitions;
}
