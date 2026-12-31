import type { ReactNode } from "react";
import type { Comment } from "../backend";
import { PersonName } from "../shared/Avatar";
import { fullDate } from "../shared/dates";
import { RichText } from "../shared/RichText";
import { tip } from "../shared/Tooltip";
import { threadIdOf, type Thread } from "./threads";

interface EntryProps {
  /** The IDs of the comments that the user has not seen before. */
  fresh: ReadonlySet<string>;
  /** The ID of the one that stands out, because the user wants to see it. */
  wantedId: string | undefined;
  /** Called when it has stood out long enough. */
  onSeen: () => void;
  /** Called with the ID of the thread. */
  onReply: (threadId: string) => void;
}

interface Props extends EntryProps {
  thread: Thread;
  /** Where the user writes a reply. */
  children?: ReactNode;
}

/** A comment with the replies to it. Jira has no deeper levels. */
export function CommentThread({ thread, children, ...props }: Props) {
  const { first, replies } = thread;
  return (
    <div className="thread">
      {first ? (
        <Entry comment={first} {...props} />
      ) : (
        <p className="muted">{replies.length > 1 ? "Replies" : "Reply"} to an earlier comment</p>
      )}
      {(replies.length > 0 || children) && (
        <div className="replies" role="group" aria-label="Replies">
          {replies.map((reply) => (
            <Entry key={reply.id} comment={reply} {...props} />
          ))}
          {children}
        </div>
      )}
    </div>
  );
}

function Entry(props: { comment: Comment } & EntryProps) {
  const { comment, fresh, wantedId, onSeen, onReply } = props;
  const threadId = threadIdOf(comment);
  return (
    <article
      data-comment={comment.id}
      data-wanted={wantedId === comment.id || undefined}
      onAnimationEnd={onSeen}
    >
      <p>
        <strong>
          <PersonName person={comment.author} none="Unknown" />
        </strong>{" "}
        <span className="muted">
          {comment.isWaiting ? "Not sent yet" : fullDate(comment.created)}
        </span>
        {comment.isInternal && <span className="internal">Only your team</span>}
        {fresh.has(comment.id) && <span className="is-new">New</span>}
      </p>
      {threadId !== undefined && (
        <div className="comment-actions">
          <button
            type="button"
            aria-label={`Reply to ${comment.author?.name ?? "this comment"}`}
            {...tip("Reply", "reply")}
            onClick={() => onReply(threadId)}
          >
            Reply
          </button>
        </div>
      )}
      <div className="rich-text">
        <RichText node={comment.body} />
      </div>
    </article>
  );
}
