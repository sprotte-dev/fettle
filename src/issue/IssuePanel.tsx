import { use, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { keepIssue, openIssue, readIssue, type Issue, type Parent } from "../backend";
import { ACTIONS, useActions, useProvide } from "../shared/actions";
import { useUnsent } from "../shared/drafts";
import { CloseIcon, ExternalIcon, LinkIcon, SubtaskIcon } from "../shared/icons";
import { isPlain } from "../shared/plainText";
import { MemoryContext } from "../shared/saved";
import { ActionButton, tip } from "../shared/Tooltip";
import { SETTLED, useIssue } from "../shared/useIssue";
import { CommentForm } from "./CommentForm";
import { Comments } from "./Comments";
import { Description, isCurrent } from "./Description";
import { Fields } from "./Fields";
import { Summary } from "./Summary";
import "./IssuePanel.css";

interface Props {
  id: string;
  /** What the list or the search already knows, so that the issue is there at once. */
  known: Issue | undefined;
  /** The title of the list that the issue covers in a small window. */
  back: string | undefined;
}

/** The open issue. It stays the same panel while the user moves through the list. */
export function IssuePanel({ id, known, back }: Props) {
  const actions = useActions();
  const { shell } = actions;
  const memory = use(MemoryContext);
  const scroller = useRef<HTMLElement>(null);
  /** Of the summary or description, whichever is open. */
  const textField = useRef<HTMLTextAreaElement>(null);
  const commentField = useRef<HTMLTextAreaElement>(null);
  const { details, error, isLoading, loadError, retry } = useIssue(id);
  const issue = details ?? (known?.id === id ? known : undefined);

  /** The text field that is open. Comments always have theirs. */
  const [editing, setEditing] = useState<{ id: string; field: "summary" | "description" }>();
  if (editing && editing.id !== id) setEditing(undefined);
  function edit(field: "summary" | "description") {
    setEditing({ id, field });
    // It stays open without the focus when it contains a new text.
    if (editing?.field === field) textField.current?.focus();
  }
  function leaveText() {
    setEditing(undefined);
    scroller.current?.focus();
  }

  const unsent = useUnsent(id);
  const [first] = unsent;
  const comment = details ? () => commentField.current?.focus() : undefined;

  function editDescription() {
    if (!details) return;
    // The draft knows what it was based on.
    if (unsent.includes("description")) return () => edit("description");
    if (!isCurrent(details)) return;
    return isPlain(details.description)
      ? () => edit("description")
      : () => actions.run("openInJira", details);
  }

  async function openParent({ key }: Parent) {
    const parent = await readIssue(await openIssue(key));
    // Asking Jira takes a while, and the user may have gone on.
    if (parent && actions.parts.panel?.issue?.id === id) shell.open(parent, true);
  }

  const parent = issue?.parent;
  useProvide("panel", {
    issue,
    focus: () => scroller.current?.focus(),
    coversView: back !== undefined,
    editSummary: issue && (() => edit("summary")),
    editDescription: editDescription(),
    comment,
    continueText: first === "comment" ? comment : first && (() => edit(first)),
    openParent: parent ? () => shell.tell(openParent(parent)) : undefined,
  });

  const isGone = details === null;
  const close = useEffectEvent(shell.closeIssue);
  useEffect(() => {
    if (isGone) close();
  }, [isGone]);

  useLayoutEffect(() => {
    scroller.current!.scrollTop = 0;
  }, [id]);

  // Issues the user only passes on the way to another one do not count as opened.
  useEffect(() => {
    const timer = setTimeout(async () => {
      await keepIssue(id);
      memory.outdate({ issues: [], lists: [{ kind: "recent" }], projects: false });
    }, SETTLED);
    return () => clearTimeout(timer);
  }, [id, memory]);

  return (
    <section className="issue-panel" aria-label="Open issue">
      <header className="toolbar" data-tauri-drag-region="deep">
        {back !== undefined && (
          <button type="button" onClick={shell.closeIssue}>
            ‹ {back}
          </button>
        )}
        <button
          type="button"
          className="key"
          {...tip("Copy key", "copyKey")}
          onClick={() => actions.run("copyKey")}
        >
          {issue?.key}
        </button>
        {unsent.length > 0 && (
          <button
            type="button"
            className="unsent"
            {...tip(`Continue the ${unsent.join(" and ")}`)}
            onClick={() => actions.run("continueText")}
          >
            Unsent text
          </button>
        )}
        <span className="space" />
        {issue && ACTIONS.createSubtask.prepare?.(actions.context(issue)) && (
          <ActionButton action="createSubtask">
            <SubtaskIcon />
          </ActionButton>
        )}
        <ActionButton action="copyLink">
          <LinkIcon />
        </ActionButton>
        <ActionButton action="openInJira">
          <ExternalIcon />
        </ActionButton>
        {back === undefined && (
          <ActionButton action="close">
            <CloseIcon />
          </ActionButton>
        )}
      </header>
      <article ref={scroller} className="issue" tabIndex={-1} aria-label={issue?.key}>
        {issue && (
          <div className="issue-content" data-issue={id}>
            <Summary
              key={id}
              issue={issue}
              isEditing={editing?.field === "summary"}
              onEdit={() => edit("summary")}
              onClose={() => setEditing(undefined)}
              onLeave={leaveText}
              field={textField}
            />
            <Fields issue={issue} />
            {error !== undefined && <p role="alert">The issue could not be read: {error}</p>}
            {loadError !== undefined && (
              <p className="not-loaded" role="alert">
                The details could not be loaded: {loadError}{" "}
                <button type="button" onClick={retry}>
                  Try again
                </button>
              </p>
            )}
            {details && (
              <Description
                key={`description ${id}`}
                details={details}
                isLoading={isLoading}
                isEditing={editing?.field === "description"}
                onEdit={() => edit("description")}
                onLeave={leaveText}
                field={textField}
              />
            )}
            {details && (
              <Comments details={details}>
                <CommentForm
                  key={`comment ${id}`}
                  issueId={id}
                  count={details.comments.length}
                  field={commentField}
                  onLeave={() => scroller.current?.focus()}
                />
              </Comments>
            )}
          </div>
        )}
      </article>
    </section>
  );
}
