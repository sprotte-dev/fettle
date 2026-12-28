import { useState } from "react";
import type { Edit, RejectedChange } from "../backend";

interface Props {
  rejected: RejectedChange[];
  /** Both reject with a message for the user. */
  onRetry: (id: number) => Promise<unknown>;
  onDiscard: (id: number) => Promise<unknown>;
}

/** Explains changes that Jira did not accept, one at a time. */
export function RejectedChanges({ rejected, ...actions }: Props) {
  const [change] = rejected;
  return change && <Rejected key={change.id} change={change} count={rejected.length} {...actions} />;
}

interface RejectedProps extends Omit<Props, "rejected"> {
  change: RejectedChange;
  count: number;
}

function Rejected({ change, count, onRetry, onDiscard }: RejectedProps) {
  const [error, setError] = useState<string>();
  const run = (action: (id: number) => Promise<unknown>) =>
    action(change.id).then(
      () => setError(undefined),
      (error) => setError(String(error)),
    );

  return (
    <div className="rejected" role="alert">
      <p>
        <strong>
          {change.issueKey}: {describe(change.edit)}
        </strong>{" "}
        {error ?? change.reason}
      </p>
      {count > 1 && <span className="muted">1 of {count}</span>}
      <button onClick={() => run(onRetry)}>
        {change.isConflict ? "Change anyway" : "Try again"}
      </button>
      <button onClick={() => run(onDiscard)}>Dismiss</button>
    </div>
  );
}

function describe(edit: Edit) {
  switch (edit.field) {
    case "status":
      return `Status not changed to ${edit.value.name}.`;
    case "assignee":
      return edit.value ? `Not assigned to ${edit.value.name}.` : "Assignee not removed.";
    case "comment":
      return `Comment not added: "${edit.value}".`;
    case "summary":
      return `Summary not changed to "${edit.value}".`;
    case "description":
      return "Description not changed.";
    case "priority":
      return edit.value ? `Priority not changed to ${edit.value.name}.` : "Priority not removed.";
    case "labels":
      return "Labels not changed.";
    case "due":
      return edit.value ? `Due date not changed to ${edit.value}.` : "Due date not removed.";
    case "parent":
      return edit.value ? `Not moved to ${edit.value.key}.` : "Parent not removed.";
  }
}
