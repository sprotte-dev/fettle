import type { Comment } from "../backend";
import { PersonName } from "../shared/Avatar";
import { fullDate } from "../shared/dates";
import { RichText } from "../shared/RichText";
import type { Thread } from "./threads";

interface Marks {
  /** The IDs of the comments that the user has not seen before. */
  fresh: ReadonlySet<string>;
  /** The ID of the one that stands out, because the user wants to see it. */
  wantedId: string | undefined;
  /** Called when it has stood out long enough. */
  onSeen: () => void;
}

/** A comment with the replies to it. Jira has no deeper levels. */
export function CommentThread({ thread, ...marks }: { thread: Thread } & Marks) {
  const { first, replies } = thread;
  return (
    <div className="thread">
      {first ? (
        <Entry comment={first} {...marks} />
      ) : (
        <p className="muted">{replies.length === 1 ? "Reply" : "Replies"} to an earlier comment</p>
      )}
      {replies.length > 0 && (
        <div className="replies" role="group" aria-label="Replies">
          {replies.map((reply) => (
            <Entry key={reply.id} comment={reply} {...marks} />
          ))}
        </div>
      )}
    </div>
  );
}

function Entry({ comment, fresh, wantedId, onSeen }: { comment: Comment } & Marks) {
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
      <div className="rich-text">
        <RichText node={comment.body} />
      </div>
    </article>
  );
}
