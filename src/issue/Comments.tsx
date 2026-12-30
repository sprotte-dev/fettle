import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { allComments, type Comment, type IssueDetails } from "../backend";
import { useActions } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { fullDate } from "../shared/dates";
import { RichText } from "../shared/RichText";
import { SETTLED } from "../shared/useIssue";
import type { Spot } from "../shell/history";

interface Props {
  details: IssueDetails;
  /** Whether Jira has nothing newer. */
  isCurrent: boolean;
  /** The IDs of the comments that the user has not seen before. */
  fresh: ReadonlySet<string>;
  /** The one that the user wants to see. */
  wanted: { id: string } | undefined;
  spot: Spot;
  /** Gives the focus back to the page when the button that had it is gone. */
  onLeave: () => void;
  /** Where the user writes a new one. */
  children: ReactNode;
}

/** An issue comes with its latest comments. The older ones are loaded when the user wants them. */
export function Comments({ details, isCurrent, fresh, wanted, spot, onLeave, children }: Props) {
  const { tell } = useActions().shell;
  const { commentCount, comments: latest } = details;
  const { older, error, isLoading, load, section } = useOlder(details, spot, onLeave);
  const comments = [...older, ...latest];
  const missing = commentCount - comments.length;
  /** The last one that has stood out long enough, or that is missing. Coming back is no new request. */
  const [done, setDone] = useState(spot.top === undefined ? undefined : wanted);
  const sought = wanted === done ? undefined : wanted;

  const find = useEffectEvent(async (sought: { id: string }, isSought: () => boolean) => {
    const { all, error } = await load();
    if (!isSought() || all?.some(({ id }) => id === sought.id)) return;
    if (!all && error === undefined) return;
    setDone(sought);
    const reason = all ? "is no longer in Jira" : `could not be loaded: ${error}`;
    tell(Promise.reject(`The comment ${reason}`));
  });
  const isUnknown = isCurrent && sought && !comments.some(({ id }) => id === sought.id);
  useEffect(() => {
    if (!isUnknown) return;
    let isSought = true;
    const timer = setTimeout(() => find(sought, () => isSought), SETTLED);
    return () => {
      clearTimeout(timer);
      isSought = false;
    };
  }, [isUnknown, sought]);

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
        <article
          key={comment.id}
          data-comment={comment.id}
          data-wanted={sought?.id === comment.id || undefined}
          onAnimationEnd={() => setDone(sought)}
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
      ))}
      {children}
    </section>
  );
}

function useOlder({ id, comments, detailsFrom }: IssueDetails, spot: Spot, onLeave: () => void) {
  const section = useRef<HTMLElement>(null);
  const [loaded, setLoaded] = useState<Comment[]>();
  const [error, setError] = useState<string>();
  const [isLoading, setLoading] = useState(false);
  const latestRequest = useRef(0);
  /** What the user was looking at when the older ones arrived. */
  const place = useRef<{ kept?: Element; top: number; hadFocus: boolean }>(undefined);

  /** Resolves to all comments or to why it has failed, and to neither after another request. */
  async function request(): Promise<{ all?: Comment[]; error?: string }> {
    const request = ++latestRequest.current;
    const isLatest = () => request === latestRequest.current;
    try {
      const all = await allComments(id);
      if (!isLatest()) return {};
      const comment = section.current?.querySelector("article");
      const hadFocus = document.activeElement === section.current?.querySelector("button");
      const top = section.current?.getBoundingClientRect().top ?? Infinity;
      // On a large screen, the other texts are next to the comments and would scroll along.
      const texts = section.current?.previousElementSibling?.getBoundingClientRect();
      const isBesideTexts = texts !== undefined && texts.bottom > Math.max(top, 0);
      // Further down, nothing on the screen moves.
      if (comment && (top < innerHeight || hadFocus)) {
        const kept = isBesideTexts ? undefined : comment;
        place.current = { kept, top: comment.getBoundingClientRect().top, hadFocus };
      }
      setLoaded(all);
      return { all };
    } catch (error) {
      return isLatest() ? { error: String(error) } : {};
    }
  }

  async function load() {
    if (isLoading) return {};
    setLoading(true);
    setError(undefined);
    const outcome = await request();
    setError(outcome.error);
    setLoading(false);
    return outcome;
  }

  const loadAgain = useEffectEvent(load);
  useEffect(() => {
    if (loaded) spot.hasOlder = true;
    else if (spot.hasOlder) void loadAgain();
  }, [spot, loaded]);

  // The older ones are not part of the issue, so its new version does not bring them along.
  const reload = useEffectEvent(() => loaded && request());
  useEffect(() => {
    void reload();
  }, [detailsFrom]);

  // Nothing may move away from under the eyes of the user.
  useLayoutEffect(() => {
    if (!place.current) return;
    const { kept, top, hadFocus } = place.current;
    place.current = undefined;
    const scroller = kept?.closest(".issue");
    if (kept && scroller) scroller.scrollTop += kept.getBoundingClientRect().top - top;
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
