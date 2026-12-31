import type { ReactNode } from "react";
import type { Comment, OwnComments } from "../backend";
import { PersonName } from "../shared/Avatar";
import { fullDate } from "../shared/dates";
import { RichText } from "../shared/RichText";
import { tip } from "../shared/Tooltip";
import { isOwn, threadIdOf, type Thread } from "./threads";

/** Fettle adds the formatting of an internal comment right after sending it, see `send.rs`. */
const FORMATTING = 10_000;

interface EntryProps {
  /** The IDs of the comments that the user has not seen before. */
  fresh: ReadonlySet<string>;
  /** The ID of the one that stands out, because the user wants to see it. */
  wantedId: string | undefined;
  /** Called when it has stood out long enough. */
  onSeen: () => void;
  /** Called with the ID of the thread. */
  onReply: (threadId: string) => void;
  own: OwnComments;
  /** Called with the ID of the comment. */
  onEdit: (id: string) => void;
  onDelete: (comment: Comment) => void;
  /** Takes the place of a text that the user is changing. */
  editForm: (comment: Comment) => ReactNode;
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
  const { comment, fresh, wantedId, onSeen, onReply, own, onEdit, onDelete, editForm } = props;
  const threadId = threadIdOf(comment);
  const canChange = isOwn(comment, own);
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
        {isEdited(comment) && (
          <span className="muted edited" {...tip(`Edited ${fullDate(comment.updated)}`)}>
            Edited
          </span>
        )}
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
          {canChange && own.canEdit && (
            <button
              type="button"
              aria-label="Edit comment"
              {...tip("Edit", "editComment")}
              onClick={() => onEdit(comment.id)}
            >
              Edit
            </button>
          )}
          {canChange && own.canDelete && (
            <button type="button" aria-label="Delete comment" onClick={() => onDelete(comment)}>
              Delete
            </button>
          )}
        </div>
      )}
      {editForm(comment) || (
        <div className="rich-text">
          <RichText node={comment.body} />
        </div>
      )}
    </article>
  );
}

function isEdited(comment: Comment): comment is Comment & { updated: string } {
  const { created, updated, isInternal } = comment;
  if (updated === null) return false;
  return Date.parse(updated) - Date.parse(created) > (isInternal ? FORMATTING : 0);
}
