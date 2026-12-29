import { use, useState } from "react";
import {
  discardChange,
  openInJira,
  readIssue,
  retryChange,
  type Draft,
  type DraftField,
  type Edit,
  type IssueDetails,
  type RejectedChange,
  type Transition,
} from "../backend";
import { useActions } from "../shared/actions";
import { DraftsContext } from "../shared/drafts";
import { valueText } from "../shared/fieldText";
import { asksResolution, findTransition, ResolutionPicker } from "../shared/pickers";
import { toText } from "../shared/plainText";
import { announce } from "../shared/saved";

/** Explains changes that Jira did not accept, one at a time. */
export function RejectedChanges({ rejected }: { rejected: RejectedChange[] }) {
  const [change] = rejected;
  return change && <Rejected key={change.id} change={change} count={rejected.length} />;
}

function Rejected({ change, count }: { change: RejectedChange; count: number }) {
  const { id, issueId, edit } = change;
  const { shell } = useActions();
  const drafts = use(DraftsContext);
  const [error, setError] = useState<string>();
  const [picker, setPicker] = useState<{
    issue: IssueDetails;
    transition: Transition;
    anchor: Element;
  }>();
  const [openInJiraReason, setOpenInJiraReason] = useState<string>();
  // A new comment would be the second one.
  const written = change.hasArrived ? undefined : writtenIn(edit);

  const run = (work: Promise<unknown>) =>
    work.then(
      () => setError(undefined),
      (error) => setError(String(error)),
    );

  async function retry() {
    await retryChange(id);
    await announce("all");
  }

  async function dismiss() {
    await discardChange(id);
    await announce("all");
  }

  async function chooseResolution(anchor: Element) {
    if (edit.field !== "status") return;
    const transition = await findTransition(issueId, edit.value.id);
    if (!transition || !asksResolution(transition)) {
      return setOpenInJiraReason(
        transition?.needsInput
          ? "Jira requires additional fields for this status."
          : "Jira offers no resolution to choose from.",
      );
    }
    const issue = await readIssue(issueId);
    if (!issue) throw "The issue is not saved any more.";
    setPicker({ issue, transition, anchor });
  }

  /** Makes the text a draft again, so that the user can change it. */
  async function editAgain({ field, name = field, ...written }: Written) {
    const issue = await readIssue(issueId);
    if (!issue) throw "The issue is not saved any more.";
    await drafts.read(issueId, field);
    if (drafts.state(issueId, field).draft) throw `Finish the other unsent ${name} first.`;
    // Not what Jira has now. Otherwise, sending it would silently replace what someone else wrote.
    drafts.change(issueId, field, { ...written, before: change.before });
    await drafts.flush();
    // Until it is saved there, the rejected change is the only safe copy.
    const { error } = drafts.state(issueId, field);
    if (error !== undefined) throw error;
    shell.open(issue, true);
    await dismiss();
  }

  return (
    <div className="rejected" role="alert">
      <p>
        <strong>
          {change.issueKey}: {describe(change)}
        </strong>{" "}
        {error ?? openInJiraReason ?? change.reason}
      </p>
      {count > 1 && <span className="muted">1 of {count}</span>}
      {written && <button onClick={() => run(editAgain(written))}>Edit</button>}
      {!change.needsResolution ? (
        <button onClick={() => run(retry())}>
          {change.isConflict ? "Change anyway" : "Try again"}
        </button>
      ) : openInJiraReason ? (
        <button onClick={() => run(openInJira(issueId))}>Open in Jira</button>
      ) : (
        <button onClick={(event) => run(chooseResolution(event.currentTarget))}>
          Choose resolution
        </button>
      )}
      <button onClick={() => run(dismiss())}>Dismiss</button>
      {picker && <ResolutionPicker {...picker} onClose={() => setPicker(undefined)} />}
    </div>
  );
}

interface Written extends Omit<Draft, "before"> {
  field: DraftField;
  name?: string;
}

function writtenIn(edit: Edit): Written | undefined {
  switch (edit.field) {
    case "summary":
      return { field: edit.field, text: edit.value };
    case "comment": {
      const { body, audience } = edit.value;
      return { field: edit.field, text: toText(body), document: body, audience };
    }
    case "description":
      return { field: edit.field, text: toText(edit.value), document: edit.value };
    case "field": {
      const { id, name, value } = edit.value;
      if (value?.kind !== "longText") return;
      return { field: id, name, text: toText(value.content), document: value.content };
    }
  }
}

function describe({ edit, hasArrived }: RejectedChange) {
  switch (edit.field) {
    case "status":
      return `Status not changed to ${edit.value.name}.`;
    case "assignee":
      return edit.value ? `Not assigned to ${edit.value.name}.` : "Assignee not removed.";
    case "comment":
      return `Comment not ${hasArrived ? "formatted" : "added"}: "${toText(edit.value.body)}".`;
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
    case "entries":
      return `${edit.value.name} not changed.`;
    case "field": {
      const { name, type, value } = edit.value;
      if (!value) return `${name} not emptied.`;
      if (value.kind === "longText") return `${name} not changed.`;
      return `${name} not changed to ${valueText(value, type)}.`;
    }
  }
}
