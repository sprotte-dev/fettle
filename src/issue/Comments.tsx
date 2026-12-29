import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { allComments, type Comment, type IssueDetails } from "../backend";
import { PersonName } from "../shared/Avatar";
import { fullDate } from "../shared/dates";
import { RichText } from "../shared/RichText";

interface Props {
  details: IssueDetails;
  /** The IDs of the comments that the user has not seen before. */
  fresh: ReadonlySet<string>;
  /** Gives the focus back to the page when the button that had it is gone. */
  onLeave: () => void;
  /** Where the user writes a new one. */
  children: ReactNode;
}

/** An issue comes with its latest comments. The older ones are loaded when the user wants them. */
export function Comments({ details, fresh, onLeave, children }: Props) {
  const { commentCount, comments: latest } = details;
  const { older, error, isLoading, load, section } = useOlder(details, onLeave);
  const comments = [...older, ...latest];
  const missing = commentCount - comments.length;
  return (
    <section ref={section} className="comments" aria-label="Comments">
      <h2>Comments</h2>
      {error !== undefined && <p role="alert">The older comments could not be loaded: {error}</p>}
      {missing > 0 && (
        <button type="button" aria-busy={isLoading} onClick={load}>
          {isLoading
            ? "Loading older comments"
            : `Show ${missing} older ${missing === 1 ? "comment" : "comments"}`}
        </button>
      )}
      {comments.map((comment) => (
        <article key={comment.id} data-comment={comment.id}>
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
      ))}
      {children}
    </section>
  );
}

function useOlder({ id, comments, detailsFrom }: IssueDetails, onLeave: () => void) {
  const section = useRef<HTMLElement>(null);
  const [loaded, setLoaded] = useState<Comment[]>();
  const [error, setError] = useState<string>();
  const [isLoading, setLoading] = useState(false);
  const latestRequest = useRef(0);
  /** What the user was looking at when the older ones arrived. */
  const place = useRef<{ comment: Element; top: number; hadFocus: boolean }>(undefined);

  /** Resolves to why it has failed. */
  async function request() {
    const request = ++latestRequest.current;
    const isLatest = () => request === latestRequest.current;
    try {
      const all = await allComments(id);
      if (!isLatest()) return;
      const comment = section.current?.querySelector("article");
      if (comment) {
        const hadFocus = document.activeElement === section.current?.querySelector("button");
        place.current = { comment, top: comment.getBoundingClientRect().top, hadFocus };
      }
      setLoaded(all);
    } catch (error) {
      if (isLatest()) return String(error);
    }
  }

  async function load() {
    if (isLoading) return;
    setLoading(true);
    setError(undefined);
    setError(await request());
    setLoading(false);
  }

  // The older ones are not part of the issue, so its new version does not bring them along.
  const reload = useEffectEvent(() => loaded && request());
  useEffect(() => {
    reload();
  }, [detailsFrom]);

  // Nothing may move away from under the eyes of the user.
  useLayoutEffect(() => {
    if (!place.current) return;
    const { comment, top, hadFocus } = place.current;
    place.current = undefined;
    const scroller = comment.closest(".issue");
    if (scroller) scroller.scrollTop += comment.getBoundingClientRect().top - top;
    if (hadFocus && document.activeElement === document.body) onLeave();
  }, [loaded, onLeave]);

  // What the issue came with is newer. Something deleted there must not come back from here.
  const known = new Set(comments.map(({ id }) => id));
  const first = comments[0] ? Date.parse(comments[0].created) : Infinity;
  const older = (loaded ?? []).filter(
    ({ id, created }) => !known.has(id) && Date.parse(created) <= first,
  );
  return { section, older, error, isLoading, load };
}
