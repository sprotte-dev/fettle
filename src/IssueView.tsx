import { useEffect, useRef, useState, type RefObject } from "react";
import { readIssue, type Issue, type IssueDetails } from "./backend";
import { Comments } from "./Comments";
import { fullDate } from "./dates";
import { RichText } from "./RichText";
import { StatusIcon } from "./StatusIcon";

interface Props {
  issue: Issue;
  commentField: RefObject<HTMLTextAreaElement | null>;
  /** Rejects with a message for the user. */
  onComment: (text: string) => Promise<unknown>;
}

/** Shows what the list already knows at once and adds the rest when it arrives. */
export function IssueView({ issue, commentField, onComment }: Props) {
  const scroller = useRef<HTMLElement>(null);
  const [details, setDetails] = useState<IssueDetails | null>();
  const [error, setError] = useState<string>();

  // Focus lets the arrow keys and Space scroll the page.
  useEffect(() => scroller.current?.focus(), []);

  useEffect(() => {
    let isCurrent = true;
    readIssue(issue.id).then(
      (details) => {
        if (!isCurrent) return;
        setDetails(details);
        setError(undefined);
      },
      (error) => isCurrent && setError(String(error)),
    );
    return () => {
      isCurrent = false;
    };
  }, [issue]);

  return (
    <article ref={scroller} className="issue" tabIndex={-1} aria-label={issue.key}>
      <div className="issue-content">
        <p className="key muted">{issue.key}</p>
        <h1>{issue.summary}</h1>
        <dl>
          <dt>Status</dt>
          <dd>
            <StatusIcon category={issue.status.category} /> {issue.status.name}
          </dd>
          {issue.priority && (
            <>
              <dt>Priority</dt>
              <dd>{issue.priority.name}</dd>
            </>
          )}
          <dt>Assignee</dt>
          <dd>{issue.assignee?.name ?? "Unassigned"}</dd>
          <dt>Updated</dt>
          <dd>{fullDate(issue.updated)}</dd>
        </dl>
        {error !== undefined && (
          <p role="alert">The description could not be loaded: {error}</p>
        )}
        {details &&
          (details.description?.content?.length ? (
            <div className="rich-text">
              <RichText node={details.description} />
            </div>
          ) : (
            <p className="muted">No description</p>
          ))}
        {details && (
          <Comments
            details={details}
            field={commentField}
            onComment={onComment}
            onLeave={() => scroller.current?.focus()}
          />
        )}
      </div>
    </article>
  );
}
