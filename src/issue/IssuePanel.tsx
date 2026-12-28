import { use, useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode } from "react";
import { keepIssue, type Issue } from "../backend";
import { useActions, useProvide, type Field } from "../shared/actions";
import { fullDate } from "../shared/dates";
import { CloseIcon } from "../shared/icons";
import { MemoryContext } from "../shared/saved";
import { StatusIcon } from "../shared/StatusIcon";
import { ActionButton, tip } from "../shared/Tooltip";
import { SETTLED, useIssue } from "../shared/useIssue";
import { Comments } from "./Comments";
import { RichText } from "../shared/RichText";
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
  const { shell } = useActions();
  const memory = use(MemoryContext);
  const scroller = useRef<HTMLElement>(null);
  const commentField = useRef<HTMLTextAreaElement>(null);
  const { details, error, isLoading, loadError, retry } = useIssue(id);
  const issue = details ?? (known?.id === id ? known : undefined);

  useProvide("panel", {
    issue,
    focus: () => scroller.current?.focus(),
    coversView: back !== undefined,
    comment: details ? () => commentField.current?.focus() : undefined,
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
        <span className="key muted">{issue?.key}</span>
        <span className="space" />
        {back === undefined && (
          <ActionButton action="close">
            <CloseIcon />
          </ActionButton>
        )}
      </header>
      <article ref={scroller} className="issue" tabIndex={-1} aria-label={issue?.key}>
        {issue && (
          <div className="issue-content" data-issue={id}>
            <h1>{issue.summary}</h1>
            <dl>
              <FieldRow name="Status" field="status" issue={issue}>
                <StatusIcon category={issue.status.category} /> {issue.status.name}
              </FieldRow>
              {issue.isComplete && (
                <FieldRow name="Priority" field="priority" issue={issue}>
                  {issue.priority?.name ?? "None"}
                </FieldRow>
              )}
              <FieldRow name="Assignee" field="assignee" issue={issue}>
                {issue.assignee?.name ?? "Unassigned"}
              </FieldRow>
              <dt>Updated</dt>
              <dd>{fullDate(issue.updated)}</dd>
            </dl>
            {error !== undefined && <p role="alert">The issue could not be read: {error}</p>}
            {loadError !== undefined && (
              <p className="not-loaded" role="alert">
                The details could not be loaded: {loadError}{" "}
                <button type="button" onClick={retry}>
                  Try again
                </button>
              </p>
            )}
            {details &&
              (details.description?.content?.length ? (
                <div className="rich-text">
                  <RichText node={details.description} />
                </div>
              ) : details.detailsFrom !== null ? (
                <p className="muted">No description</p>
              ) : (
                isLoading && (
                  <p className="muted" role="status">
                    Loading
                  </p>
                )
              ))}
            {details && (
              <Comments
                key={id}
                details={details}
                field={commentField}
                onLeave={() => scroller.current?.focus()}
              />
            )}
          </div>
        )}
      </article>
    </section>
  );
}

interface FieldRowProps {
  name: string;
  field: Field;
  issue: Issue;
  children: ReactNode;
}

function FieldRow({ name, field, issue, children }: FieldRowProps) {
  const actions = useActions();
  return (
    <>
      <dt>{name}</dt>
      <dd>
        <button
          type="button"
          data-field={field}
          {...tip(`Change ${name.toLowerCase()}`, field)}
          onClick={(event) => actions.run(field, issue, event.currentTarget)}
        >
          {children}
        </button>
      </dd>
    </>
  );
}
