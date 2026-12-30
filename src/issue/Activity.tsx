import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { allComments, type Comment, type HistoryEntry, type IssueDetails } from "../backend";
import { useActions } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { fullDate } from "../shared/dates";
import { RichText } from "../shared/RichText";
import { SETTLED } from "../shared/useIssue";
import { tip } from "../shared/Tooltip";
import type { Spot } from "../shell/history";
import { Change } from "./Change";
import { VIEWS, type ActivityView } from "./useActivityView";
import { useHistory } from "./useHistory";
import "../shared/Switch.css";

const NAMES: Record<ActivityView, string> = {
  all: "All",
  comments: "Comments",
  history: "History",
};
/** How many entries there are at first, unless they are only comments. */
const LATEST = 20;

interface Props {
  view: ActivityView;
  onShow: (view: ActivityView) => void;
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

/**
 * What people have written and changed, the latest last. An issue comes with its latest comments.
 * The older ones and the history are loaded when the user wants them.
 */
export function Activity(props: Props) {
  const { view, onShow, details, isCurrent, fresh, wanted, spot, onLeave, children } = props;
  const { tell } = useActions().shell;
  const { commentCount, comments: latest } = details;
  const hasComments = view !== "history";
  const hasChanges = view !== "comments";
  const { older, isComplete, error, isLoading, load, isExpanded, expand, keepPlace, section } =
    useOlder(details, spot, onLeave);
  const history = useHistory(details, hasChanges, keepPlace);
  const comments = [...older, ...latest];
  // Someone can have deleted one since then, and the issue still counts it.
  const missing = isComplete ? 0 : commentCount - comments.length;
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

  const lacksComments = hasComments && missing > 0;
  const oldest = comments[0] ? Date.parse(comments[0].created) : Infinity;
  // Changes between comments that are not there yet would look as if nobody had written anything.
  // Once the user has asked for them, the page says that they are loading or could not be loaded.
  const saysWhy = isExpanded && (isLoading || error !== undefined);
  const since = lacksComments && !saysWhy ? oldest : -Infinity;
  const changes = hasChanges
    ? changesOf(details, history.entries).filter(({ created }) => Date.parse(created) >= since)
    : [];
  const all = inOrder(hasComments ? comments : [], changes);
  const isWhole = !hasChanges || isExpanded || (hasComments && wanted !== undefined);
  const hidden = isWhole ? 0 : Math.max(all.length - LATEST, 0);
  const isBusy = hasComments && isLoading;

  function showOlder() {
    // Without a connection, this still shows what is here already.
    if (hasChanges) expand();
    if (lacksComments) void load();
  }
  function olderName() {
    if (isBusy) return "Loading older comments";
    if (view === "all") return "Show older activity";
    const count = hasComments ? missing : hidden;
    return `Show ${count} older ${hasComments ? "comment" : "change"}${count === 1 ? "" : "s"}`;
  }

  return (
    <section ref={section} className="activity" aria-label="Activity">
      <div className="activity-head">
        <h2>Activity</h2>
        <div className="switch" role="group" aria-label="Show">
          {VIEWS.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === view}
              {...(name === view ? undefined : tip(NAMES[name], "switchActivity"))}
              onClick={() => onShow(name)}
            >
              {NAMES[name]}
            </button>
          ))}
        </div>
      </div>
      {hasComments && error !== undefined && (
        <p role="alert">The older comments could not be loaded: {error}</p>
      )}
      {hasChanges && history.error !== undefined && (
        <p className="not-loaded" role="alert">
          The history could not be loaded: {history.error}{" "}
          <button type="button" onClick={history.retry}>
            Try again
          </button>
        </p>
      )}
      {hasChanges && !history.entries && history.error === undefined && (
        <p className="muted">Loading the history</p>
      )}
      {(lacksComments || hidden > 0) && (
        <button type="button" className="older" aria-busy={isBusy} onClick={showOlder}>
          {olderName()}
        </button>
      )}
      {all.slice(hidden).map(({ comment, change }) =>
        comment ? (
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
        ) : (
          <Change key={`change ${change.id}`} entry={change} />
        ),
      )}
      {/* A text that is not sent yet stays in there. */}
      <div hidden={!hasComments}>{children}</div>
    </section>
  );
}

/** Begins with the creation, which Jira does not count as a change. */
function changesOf(
  { creator, reporter, created }: IssueDetails,
  entries: HistoryEntry[] | undefined,
): HistoryEntry[] {
  if (!entries || !created) return entries ?? [];
  return [{ id: "created", author: creator ?? reporter, created, items: [] }, ...entries];
}

type Item =
  | { comment: Comment; change?: undefined }
  | { comment?: undefined; change: HistoryEntry };

function inOrder(comments: Comment[], changes: HistoryEntry[]): Item[] {
  const items: Item[] = [
    ...changes.map((change) => ({ change })),
    ...comments.map((comment) => ({ comment })),
  ];
  if (changes.length === 0 || comments.length === 0) return items;
  // Jira does not have it yet, and its clock can be ahead of the one here.
  const timeOf = ({ comment, change }: Item) =>
    comment?.isWaiting ? Infinity : Date.parse((comment ?? change).created);
  return items.sort((a, b) => timeOf(a) - timeOf(b));
}

function useOlder({ id, comments, detailsFrom }: IssueDetails, spot: Spot, onLeave: () => void) {
  const section = useRef<HTMLElement>(null);
  const [loaded, setLoaded] = useState<Comment[]>();
  /** The version of the issue that `loaded` belongs to. */
  const [loadedFrom, setLoadedFrom] = useState<string | null>();
  const [error, setError] = useState<string>();
  const [isLoading, setLoading] = useState(false);
  /** Whether the user wants to see more than the latest changes. */
  const [isExpanded, setExpanded] = useState(spot.hasOlderChanges ?? false);
  const latestRequest = useRef(0);
  /** What the user was looking at when something arrived. */
  const place = useRef<{ kept?: Element; top: number; hadFocus: boolean }>(undefined);

  function keepPlace() {
    const page = section.current?.closest(".issue")?.getBoundingClientRect().top ?? 0;
    const entries = [...(section.current?.querySelectorAll("article, .change") ?? [])];
    // Changes can also appear below the first one.
    const entry =
      entries.find((entry) => entry.getBoundingClientRect().bottom > page) ?? entries[0];
    const form = document.activeElement?.closest(".activity form");
    const hadFocus = document.activeElement === section.current?.querySelector(".older");
    const top = section.current?.getBoundingClientRect().top ?? Infinity;
    // On a large screen, the other texts are next to the comments and would scroll along.
    const texts = section.current?.previousElementSibling?.getBoundingClientRect();
    const isBesideTexts = texts !== undefined && texts.bottom > Math.max(top, 0);
    // Further down, nothing on the screen moves.
    if (top < innerHeight || hadFocus) {
      const kept = form ?? (isBesideTexts ? undefined : entry);
      place.current = { kept, top: kept?.getBoundingClientRect().top ?? 0, hadFocus };
    }
  }

  function expand() {
    keepPlace();
    setExpanded(true);
  }

  /** Resolves to all comments or to why it has failed, and to neither after another request. */
  async function request(): Promise<{ all?: Comment[]; error?: string }> {
    const request = ++latestRequest.current;
    const isLatest = () => request === latestRequest.current;
    try {
      const all = await allComments(id);
      if (!isLatest()) return {};
      keepPlace();
      setLoaded(all);
      setLoadedFrom(detailsFrom);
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

  // A notification about the same issue begins with a new spot.
  useEffect(() => {
    if (isExpanded) spot.hasOlderChanges = true;
  }, [spot, isExpanded]);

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
  });

  // What the issue came with is newer. Something deleted there must not come back from here.
  const known = new Set(comments.map(({ id }) => id));
  const first = comments[0] ? Date.parse(comments[0].created) : Infinity;
  const older = (loaded ?? []).filter(
    ({ id, created }) => !known.has(id) && Date.parse(created) <= first,
  );
  const isComplete = loadedFrom === detailsFrom;
  return { section, older, isComplete, error, isLoading, load, isExpanded, expand, keepPlace };
}
