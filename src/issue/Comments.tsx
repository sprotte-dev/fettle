import type { ReactNode } from "react";
import { openInJira, type IssueDetails } from "../backend";
import { fullDate } from "../shared/dates";
import { RichText } from "../shared/RichText";

interface Props {
  details: IssueDetails;
  /** Where the user writes a new one. */
  children: ReactNode;
}

export function Comments({ details, children }: Props) {
  const { id, comments, commentCount } = details;
  return (
    <section className="comments" aria-label="Comments">
      <h2>Comments</h2>
      {commentCount > comments.length && (
        <button onClick={() => openInJira(id)}>
          Show all {commentCount} comments in Jira
        </button>
      )}
      {comments.map((comment) => (
        <article key={comment.id}>
          <p>
            <strong>{comment.author ?? "Unknown"}</strong>{" "}
            <span className="muted">
              {comment.isWaiting ? "Not sent yet" : fullDate(comment.created)}
            </span>
            {comment.isInternal && <span className="internal">Only your team</span>}
          </p>
          <div className="rich-text">
            <RichText node={comment.body} />
          </div>
        </article>
      ))}
      {children}
    </section>
  );
}
