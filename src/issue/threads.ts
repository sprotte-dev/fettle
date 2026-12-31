import type { Comment } from "../backend";

export interface Thread {
  /** The ID of the first comment. */
  id: string;
  /** Missing when it has not been loaded or is no longer in Jira. */
  first?: Comment;
  replies: Comment[];
}

/** The thread to which a reply to the comment goes. `undefined` until Jira has the thread. */
export const threadIdOf = ({ id, parentId, isWaiting }: Comment) =>
  parentId ?? (isWaiting ? undefined : id);

/** Takes the oldest comment first. A thread is where its first comment is, or else its first reply. */
export function inThreads(comments: Comment[]): Thread[] {
  const threads = new Map<string, Thread>();
  for (const comment of comments) {
    const id = comment.parentId ?? comment.id;
    const thread = threads.get(id) ?? { id, replies: [] };
    if (comment.parentId === null) thread.first = comment;
    else thread.replies.push(comment);
    threads.set(id, thread);
  }
  return [...threads.values()];
}
