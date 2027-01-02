import { use, useState } from "react";
import {
  discardChange,
  expectEditable,
  openInJira,
  readIssue,
  retryChange,
  retryChanges,
  type Draft,
  type DraftField,
  type IssueDetails,
  type NewStatus,
  type RejectedChange,
  type Transition,
} from "../backend";
import { useActions } from "../shared/actions";
import { DraftsContext, editedIn, editOf, repliedTo, replyTo, statusForm } from "../shared/drafts";
import { valueText } from "../shared/fieldText";
import { toText } from "../shared/plainText";
import { announce, saveAndShow, useAccount } from "../shared/saved";
import { keysText } from "../shared/text";
import { tip } from "../shared/Tooltip";
import { findTransition, hasQuestions, TransitionQuestions } from "../shared/statusPickers";

const ASKS_FOR_NOTHING = {
  needsInput: false,
  resolutions: [],
  fields: [],
  optional: [],
  hasUnknownForm: false,
} satisfies Omit<Transition, "to">;

/** Explains changes that Jira did not accept, one at a time. The same change of several issues is one. */
export function RejectedChanges({ rejected }: { rejected: RejectedChange[] }) {
  /** Those that the user wants to see one by one, by ID. */
  const [split, setSplit] = useState<number[]>([]);
  const groups = new Map<string, RejectedChange[]>();
  for (const change of rejected) {
    const key = split.includes(change.id) ? String(change.id) : groupOf(change);
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }
  const [first] = groups;
  if (!first) return;
  const [key, changes] = first;
  return changes.length > 1 ? (
    <RejectedGroup
      key={key}
      changes={changes}
      count={groups.size}
      onSplit={() => setSplit([...split, ...changes.map(({ id }) => id)])}
    />
  ) : (
    <Rejected key={changes[0].id} change={changes[0]} count={groups.size} />
  );
}

/** What the user has to look at in every single issue stays on its own. */
function groupOf(change: RejectedChange) {
  const { id, edit, isConflict, isIncomplete } = change;
  const isComment = edit.field === "comment" || edit.field === "commentText";
  if (isComment || writtenIn(change)) return String(id);
  return JSON.stringify([edit, isConflict, isIncomplete]);
}

const answersIn = ({ edit }: RejectedChange) =>
  edit.field === "status" && !!edit.value.fields?.length;

interface GroupProps {
  changes: RejectedChange[];
  count: number;
  onSplit: () => void;
}

function RejectedGroup({ changes, count, onSplit }: GroupProps) {
  const account = useAccount();
  const [{ isConflict, isIncomplete }] = changes;
  const [error, setError] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const keys = changes.map(({ issueKey }) => issueKey);
  const reasons = new Map<string, string[]>();
  for (const { reason, issueKey } of changes) {
    reasons.set(reason, [...(reasons.get(reason) ?? []), issueKey]);
  }

  async function run(work: Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    await work.catch((error) => setError(String(error)));
    setBusy(false);
  }
  const ids = changes.map(({ id }) => id);
  const retry = () =>
    saveAndShow(
      account,
      changes.map(({ issueId }) => issueId),
      () => retryChanges(account, ids),
    );
  const dismiss = () =>
    Promise.all(ids.map((id) => discardChange(account, id))).finally(() =>
      announce(account, "all"),
    );

  return (
    <div className="rejected" role="alert">
      <p>
        <strong {...tip(keys.join(", "))}>
          {keysText(keys)}: {describe(changes[0])}
        </strong>
        {[...reasons].map(([reason, keys]) => (
          <span key={reason}>{reasons.size > 1 ? `${keysText(keys)}: ${reason}` : reason}</span>
        ))}
        {error !== undefined && <span>{error}</span>}
      </p>
      {count > 1 && <span className="muted">1 of {count}</span>}
      <button disabled={isBusy} onClick={onSplit}>
        {isIncomplete ? "Fill in" : answersIn(changes[0]) ? "Edit" : "Decide"} one by one
      </button>
      {!isIncomplete && (
        <button disabled={isBusy} onClick={() => void run(retry())}>
          {isConflict ? "Change anyway" : "Try again"}
        </button>
      )}
      <button disabled={isBusy} onClick={() => void run(dismiss())}>
        Dismiss
      </button>
    </div>
  );
}

function Rejected({ change, count }: { change: RejectedChange; count: number }) {
  const account = useAccount();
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
  const written = change.hasArrived ? undefined : writtenIn(change);
  /** There is nothing left to change, but the user can still add the text as a new comment. */
  const isLost = edit.field === "commentText" && change.inJira?.value.body === null;
  const isDeletion = edit.field === "commentText" && edit.value.body === null;
  const status = edit.field === "status" ? edit.value : undefined;
  const problem = error ?? openInJiraReason;

  const run = (work: Promise<unknown>) =>
    work.then(
      () => setError(undefined),
      (error) => setError(String(error)),
    );

  const retry = () => saveAndShow(account, [issueId], () => retryChange(account, id));

  async function dismiss() {
    await discardChange(account, id);
    await announce(account, "all");
  }

  async function fillIn(status: NewStatus, anchor: Element) {
    const transition = await findTransition(account, issueId, status.id);
    if (!transition) return setOpenInJiraReason("Jira does not allow this status any more.");
    if (transition.needsInput) {
      return setOpenInJiraReason("Jira requires something that only works there.");
    }
    // The issue can have got what was missing in the meantime.
    return hasQuestions(transition) ? ask(transition, anchor) : retry();
  }

  /** For what the user has filled in, even if the status does not need it any more. */
  async function editFields(status: NewStatus, anchor: Element) {
    const { resolution } = status;
    const transition = await findTransition(account, issueId, status.id);
    // Looking for the transition can have brought in a new version of the issue.
    const issue = await readIssue(account, issueId);
    const isUsable = transition && !transition.needsInput;
    const way = isUsable ? transition : { ...ASKS_FOR_NOTHING, to: status };
    // An issue that has the status already can still get another resolution, whatever the way asks.
    const isSentAlone = !isUsable || issue?.status.id === status.id;
    const isHidden = isSentAlone && way.resolutions.length === 0;
    return ask(isHidden && resolution ? { ...way, resolutions: [resolution] } : way, anchor);
  }

  async function ask(transition: Transition, anchor: Element) {
    await expectEditable(account, id);
    const issue = await readIssue(account, issueId);
    if (!issue) throw "The issue is not saved any more.";
    await drafts.read(issueId, statusForm(transition.to.id));
    setPicker({ issue, transition, anchor });
  }

  /** Makes the text a draft again, so that the user can change it. */
  async function editAgain({ field, name = field, ...written }: Written) {
    await expectEditable(account, id);
    const issue = await readIssue(account, issueId);
    if (!issue) throw "The issue is not saved any more.";
    await drafts.read(issueId, field);
    if (drafts.state(issueId, field).draft) throw `Finish the other unsent ${name} first.`;
    // Not what Jira has now. Otherwise, sending it would silently replace what someone else wrote.
    const before = field === "comment" ? null : seenBefore(change);
    drafts.change(issueId, field, { ...written, before });
    await drafts.flush();
    // Until it is saved there, the rejected change is the only safe copy.
    const { error } = drafts.state(issueId, field);
    if (error !== undefined) throw error;
    shell.open(issue, true, repliedTo(field) ?? editedIn(field));
    await dismiss();
  }

  return (
    <>
      <div className="rejected" role="alert">
        <p>
          <strong>
            {change.issueKey}: {describe(change)}
          </strong>
          <span>{change.reason}</span>
          {problem !== undefined && <span>{problem}</span>}
        </p>
        {count > 1 && <span className="muted">1 of {count}</span>}
        {written && (
          <button onClick={() => run(editAgain(written))}>
            {isLost ? "Use as new comment" : "Edit"}
          </button>
        )}
        {!!status?.fields?.length && !change.isIncomplete && (
          <button onClick={(event) => run(editFields(status, event.currentTarget))}>Edit</button>
        )}
        {isLost ? null : !status || !change.isIncomplete ? (
          <button onClick={() => run(retry())}>
            {!change.isConflict ? "Try again" : isDeletion ? "Delete anyway" : "Change anyway"}
          </button>
        ) : openInJiraReason ? (
          <button onClick={() => run(openInJira(account, issueId))}>Open in Jira</button>
        ) : (
          <button onClick={(event) => run(fillIn(status, event.currentTarget))}>Fill in</button>
        )}
        <button onClick={() => run(dismiss())}>Dismiss</button>
      </div>
      {picker && (
        <TransitionQuestions
          {...picker}
          given={status}
          before={change.before}
          onSaved={dismiss}
          onClose={() => setPicker(undefined)}
        />
      )}
    </>
  );
}

interface Written extends Omit<Draft, "before"> {
  field: DraftField;
  name?: string;
}

/** What the user knows by now about who can read a comment also counts for the draft. */
function seenBefore({ edit, before, inJira }: RejectedChange) {
  if (edit.field !== "commentText" || before?.field !== "commentText") return before;
  const { isInternal } = (inJira ?? edit).value;
  return { ...before, value: { ...before.value, isInternal } };
}

function writtenIn({ edit, inJira }: RejectedChange): Written | undefined {
  switch (edit.field) {
    case "summary":
      return { field: edit.field, text: edit.value };
    case "comment": {
      const { body, audience, parentId } = edit.value;
      const text = { text: toText(body), document: body, audience };
      if (parentId === undefined) return { field: edit.field, ...text };
      return { field: replyTo(parentId), name: "reply", ...text };
    }
    case "commentText": {
      const { id, body } = edit.value;
      if (!body) return;
      const text = { text: toText(body), document: body };
      if (inJira?.value.body === null) return { field: "comment", audience: "team", ...text };
      return { field: editOf(id), name: "change to the comment", ...text };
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
    case "status": {
      const { name, resolution, fields = [] } = edit.value;
      const filled = fields.map(({ name }) => name);
      if (resolution) filled.unshift(`resolution ${resolution.name}`);
      if (filled.length === 0) return `Status not changed to ${name}.`;
      // Jira may have the status already.
      return `Status ${name} with ${filled.join(", ")} not saved.`;
    }
    case "assignee":
      return edit.value ? `Not assigned to ${edit.value.name}.` : "Assignee not removed.";
    case "comment": {
      const { body, parentId } = edit.value;
      const name = parentId === undefined ? "Comment" : "Reply";
      const problem = hasArrived ? `Check this ${name.toLowerCase()} in Jira` : `${name} not added`;
      return `${problem}: "${toText(body)}".`;
    }
    case "commentText": {
      const { body } = edit.value;
      return body ? `Comment not changed to "${toText(body)}".` : "Comment not deleted.";
    }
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
    case "watching":
      return edit.value ? "Not watching this issue." : "Still watching this issue.";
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
