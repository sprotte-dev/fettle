// Changes the status of an issue, together with everything that Jira requires for it.
import { useState } from "react";
import {
  loadIssue,
  openInJira,
  readIssue,
  type Issue,
  type NewStatus,
  type Transition,
} from "../backend";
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
  const [chosen, setChosen] = useState<Transition>();
  const account = useAccount();
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  const loaded = useChoices(async () => {
    const transitions = await allowedTransitions(issue.id);
    return transitions
      .filter(({ to }) => to.id !== issue.status.id && (statusIds?.includes(to.id) ?? true))
      .map((transition) => ({
        id: transition.to.id,
        label: transition.to.name,
        icon: <StatusIcon status={transition.to} />,
        hint: transition.needsInput ? "Opens in Jira" : undefined,
        value: transition,
      }));
  });

  async function choose(transition: Transition, isOpen: () => boolean) {
    const known = await completeTransition(issue.id, transition);
    if (!isOpen()) return;
    if (!hasQuestions(known)) return applyTransition(account, issue, known);
    setChosen(known);
    return "stay";
  }

  if (chosen) return <TransitionQuestions {...props} transition={chosen} />;
  return (
    <Picker
      label={`Change status of ${issue.key}`}
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error ?? error}
      empty="Jira allows no other status for this issue"
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(transition) => run((isOpen) => choose(transition, isOpen))}
      onClose={onClose}
    />
  );
}

/** Asks Jira what it wants to know for the transition, if that is still unknown. */
export async function completeTransition(issueId: string, transition: Transition) {
  if (!transition.hasUnknownForm) return transition;
  const transitions = await loadTransitions(issueId);
  const known = transitions.find(({ to }) => to.id === transition.to.id);
  if (!known) throw "Jira does not allow this status any more.";
  return known;
}

/** Whether the user has to fill in something first, see `TransitionQuestions`. */
export const hasQuestions = ({ needsInput, resolutions, fields }: Transition) =>
  !needsInput && resolutions.length + fields.length > 0;

/** Changes the status, or opens Jira when it needs to know more. */
export const applyTransition = (account: string, { id }: Issue, { to, needsInput }: Transition) =>
  needsInput ? openInJira(id) : saveEdit(account, id, { field: "status", value: to });

interface QuestionProps extends PickerProps {
  transition: Transition;
  /** What the user has filled in before. */
  given?: NewStatus;
  /** Runs once the change is safe. */
  onSaved?: () => Promise<unknown>;
}

/** Changes the status together with what Jira requires for it. */
export const TransitionQuestions = (props: QuestionProps) =>
  props.transition.fields.length > 0 || props.given?.fields?.length ? (
    <StatusForm {...props} />
  ) : (
    <ResolutionPicker {...props} />
  );

function ResolutionPicker({
  issue,
  transition: { to, resolutions },
  anchor,
  onSaved,
  onClose,
}: QuestionProps) {
  const account = useAccount();
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  return (
    <Picker
      label={`Resolution for ${to.name}`}
      anchor={anchor}
      choices={resolutions.map(resolutionChoice)}
      error={error}
      empty=""
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(resolution) =>
        run(async () => {
          await saveEdit(account, issue.id, { field: "status", value: { ...to, resolution } });
          await onSaved?.();
        })
      }
      onClose={onClose}
    />
  );
}

/** The way to a status with everything it requires. Asks Jira when that is not known yet. */
export async function findTransition(issueId: string, statusId: string) {
  const find = (transitions: Transition[] | null) =>
    transitions?.find(({ to }) => to.id === statusId);
  const known = find(await readTransitions(issueId));
  return known && hasQuestions(known) ? known : find(await loadTransitions(issueId));
}

/** The status changes Jira allows. Loads them when they are missing. */
export const allowedTransitions = async (id: string) =>
  (await readTransitions(id)) ?? (await loadTransitions(id));

/** `null` when Fettle has not loaded them. */
const readTransitions = async (id: string) => (await readIssue(id))?.transitions ?? null;

/** Throws texts like the backend does, because the picker shows them as they are. */
async function loadTransitions(id: string) {
  await loadIssue(id);
  const transitions = await readTransitions(id);
  if (!transitions) throw "The possible statuses of this issue are not loaded yet.";
  return transitions;
}
