import { useCallback } from "react";
import {
  assignablePeople,
  openInJira,
  readIssue,
  type Edit,
  type Issue,
  type Transition,
} from "./backend";
import { ChoiceDialog } from "./ChoiceDialog";
import { StatusIcon } from "./StatusIcon";

interface Props {
  issue: Issue;
  /** Rejects with a message for the user. */
  onChange: (issue: Issue, edit: Edit) => Promise<unknown>;
  onClose: () => void;
}

export function StatusDialog({ issue, onChange, onClose }: Props) {
  const load = useCallback(async () => {
    const details = await readIssue(issue.id);
    return (details?.transitions ?? [])
      .filter(({ to }) => to.id !== issue.status.id)
      .map((transition) => ({
        id: transition.to.id,
        label: transition.to.name,
        icon: <StatusIcon category={transition.to.category} />,
        hint: transition.needsInput ? "Opens in Jira" : undefined,
        value: transition,
      }));
  }, [issue]);

  return (
    <ChoiceDialog
      label={`Change status of ${issue.key}`}
      load={load}
      onChoose={({ to, needsInput }: Transition) =>
        needsInput ? openInJira(issue.id) : onChange(issue, { field: "status", value: to })
      }
      empty="Jira allows no other status for this issue"
      onClose={onClose}
    />
  );
}

export function AssigneeDialog({ issue, onChange, onClose }: Props) {
  const load = useCallback(async () => {
    const [user, ...others] = await assignablePeople(issue.id);
    return [
      { id: user.id, label: user.name, hint: "You", value: user },
      { id: "", label: "Unassigned", value: null },
      ...others.map((person) => ({ id: person.id, label: person.name, value: person })),
    ].filter(({ id }) => id !== (issue.assignee?.id ?? ""));
  }, [issue]);

  return (
    <ChoiceDialog
      label={`Assign ${issue.key}`}
      load={load}
      onChoose={(person) => onChange(issue, { field: "assignee", value: person })}
      empty="Nobody else can be assigned"
      onClose={onClose}
    />
  );
}
