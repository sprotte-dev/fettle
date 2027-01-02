import {
  use,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import {
  allComments,
  changeIssue,
  type Comment,
  type CommentText,
  type HistoryEntry,
  type IssueDetails,
} from "../backend";
import { useActions } from "../shared/actions";
import { Confirm } from "../shared/Confirm";
import { DraftsContext, editOf } from "../shared/drafts";
import { hasNoFocus } from "../shared/keys";
import { announce, useAccount } from "../shared/saved";
import { SETTLED } from "../shared/useIssue";
import { tip } from "../shared/Tooltip";
import type { Spot } from "../shell/history";
import { Change } from "./Change";
import { CommentPicker } from "./CommentPicker";
import { CommentThread } from "./CommentThread";
import type { LoadedComments } from "./fileUses";
import { inThreads, isOwn, threadIdOf, type Thread } from "./threads";
import { VIEWS, type ActivityView } from "./useActivityView";
import { useHistory } from "./useHistory";
import "../shared/Switch.css";

const NAMES: Record<ActivityView, string> = {
  all: "All",
  comments: "Comments",
  history: "History",
};
const LABELS: Record<CommentAction, string> = {
  reply: "Reply to",
  edit: "Edit comment",
  delete: "Delete comment",
};
/** How many entries there are at first, unless they are only comments. */
const LATEST = 20;

export type CommentAction = "reply" | "edit" | "delete";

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
  /** The IDs of the threads with a text field for a reply. */
  replyingTo: ReadonlySet<string>;
  onReply: (threadId: string) => void;
  replyForm: (thread: Thread) => ReactNode;
  /**
   * The comments that the user has changed without saving it, and the one they are in, by ID. Each
   * is as it was before, if there is a draft that knows it.
   */
  edits: ReadonlyMap<string, CommentText | undefined>;
  /** The ID of the comment with an open editor. */
  editing: string | undefined;
  onEdit: (commentId: string) => void;
  /** Called with the comment as it is without the change. */
  editForm: (comment: CommentText, isOpen: boolean) => ReactNode;
  /** Called with the ID of the comment. */
  onDeleted: (commentId: string) => void;
  /** What the user is asked to choose a comment for. */
  choosing?: CommentAction;
  onChosen: () => void;
  /** Also has the older comments once they are here. */
  loaded: Ref<LoadedComments>;
  /** Where the user writes a new one. */
  children: ReactNode;
}

/**
 * What people have written and changed, the latest last. Replies are below what they reply to. An
 * issue comes with its latest comments. The older ones and the history are loaded when the user
 * wants them.
 */
export function Activity(props: Props) {
  const { view, onShow, details, isCurrent, fresh, wanted, spot, onLeave, children } = props;
  const { replyingTo, onReply, replyForm, edits, editing, onEdit, editForm } = props;
  const { onDeleted } = props;
  const { choosing, onChosen } = props;
  const { tell } = useActions().shell;
  const account = useAccount();
  const drafts = use(DraftsContext);
  const { commentCount, comments: latest, ownComments: own } = details;
  const hasComments = view !== "history";
  const hasChanges = view !== "comments";
  const { older, isComplete, error, isLoading, load, isExpanded, expand, keepPlace, section } =
    useOlder(details, spot, onLeave);
  const history = useHistory(details, hasChanges, keepPlace);
  const comments = [...older, ...latest];
  // Someone can have deleted one since then, and the issue still counts it.
  const missing = isComplete ? 0 : commentCount - comments.length;
  useImperativeHandle(props.loaded, () => ({ comments, isComplete: missing <= 0 }));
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
  const threads = hasComments ? inThreads(comments) : [];
  const all = inOrder(threads, changes);
  const isWhole = !hasChanges || isExpanded || (hasComments && wanted !== undefined);
  const start = isWhole ? 0 : countOlder(all);
  const isInUse = ({ id, first, replies }: Thread) =>
    replyingTo.has(id) || [first, ...replies].some((comment) => comment && edits.has(comment.id));
  const shown = all.filter(({ thread }, index) => index >= start || (thread && isInUse(thread)));
  const hidden = all.length - shown.length;
  const isBusy = hasComments && isLoading;
  // What the user has written must not depend on a comment that is not loaded or no longer there.
  const lost = [...(hasComments ? replyingTo : [])]
    .filter((id) => !threads.some((thread) => thread.id === id))
    .map((id): Item => ({ thread: { id, replies: [] } }));

  /** What the open editor belongs to. Without its comment, it stands on its own until it closes. */
  const [open, setOpen] = useState<CommentText & { isAlone: boolean }>();
  const isHere = (id: string) => comments.some((comment) => comment.id === id);
  if (open?.id !== editing) {
    const comment = comments.find(({ id }) => id === editing);
    const text = comment ?? edits.get(editing!);
    if (text) setOpen({ ...asText(text), isAlone: !comment });
    else if (open) setOpen(undefined);
  } else if (open && !open.isAlone && !isHere(open.id)) {
    setOpen({ ...open, isAlone: true });
  }
  const alone = open?.isAlone ? open : undefined;
  const lostEdits = [...(hasComments ? edits.keys() : [])].flatMap((id) =>
    id === alone?.id ? alone : isHere(id) ? [] : (edits.get(id) ?? []),
  );

  const [deleting, setDeleting] = useState<Comment>();
  async function remove(comment: Comment) {
    const { id } = comment;
    const field = "commentText";
    const before = asText(comment);
    await changeIssue(
      account,
      details.id,
      { field, value: { ...before, body: null } },
      { field, value: before },
    );
    onDeleted(id);
    await drafts.forget(details.id, editOf(id));
    await announce(account, "all");
  }

  const choices = comments.filter((comment) =>
    choosing === "reply" ? threadIdOf(comment) !== undefined : isOwn(comment, own),
  );
  function choose(comment: Comment) {
    onChosen();
    if (choosing === "reply") onReply(threadIdOf(comment)!);
    else if (choosing === "edit") onEdit(comment.id);
    else setDeleting(comment);
  }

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
      {/* In one list, so that the text field stays the same when its comment arrives. */}
      {[...shown, ...lost].map(({ thread, change }) =>
        thread ? (
          <CommentThread
            key={thread.id}
            thread={thread}
            fresh={fresh}
            wantedId={sought?.id}
            onSeen={() => setDone(sought)}
            onReply={onReply}
            own={own}
            onEdit={onEdit}
            onDelete={setDeleting}
            editForm={(comment) =>
              edits.has(comment.id) &&
              comment.id !== alone?.id &&
              editForm(asText(comment), comment.id === editing)
            }
          >
            {replyingTo.has(thread.id) && replyForm(thread)}
          </CommentThread>
        ) : (
          <Change key={`change ${change.id}`} entry={change} />
        ),
      )}
      {lostEdits.map((text) => (
        <article key={`edit ${text.id}`}>
          <p className="muted">Your change to an earlier comment</p>
          {editForm(asText(text), text.id === editing)}
        </article>
      ))}
      {/* A text that is not sent yet stays in there. */}
      <div hidden={!hasComments}>{children}</div>
      {choosing && (
        <CommentPicker
          label={LABELS[choosing]}
          comments={choices}
          empty={missing > 0 ? "Show the older comments to choose one" : "No comments"}
          onChoose={choose}
          onClose={onChosen}
        />
      )}
      {deleting && (
        <Confirm
          title="Delete your comment?"
          text={`Nobody can bring it back, not even in Jira. Replies to it stay.${
            edits.get(deleting.id) ? " Your unsaved change to it goes as well." : ""
          }`}
          action="Delete"
          onConfirm={() => remove(deleting)}
          onClose={() => {
            flushSync(() => setDeleting(undefined));
            // The button that opened the dialog is gone with the comment.
            if (hasNoFocus()) onLeave();
          }}
        />
      )}
    </section>
  );
}

const asText = ({ id, body, isInternal }: CommentText): CommentText => ({ id, body, isInternal });

/** Begins with the creation, which Jira does not count as a change. */
function changesOf(
  { creator, reporter, created }: IssueDetails,
  entries: HistoryEntry[] | undefined,
): HistoryEntry[] {
  if (!entries || !created) return entries ?? [];
  return [{ id: "created", author: creator ?? reporter, created, items: [] }, ...entries];
}

type Item = { thread: Thread; change?: undefined } | { thread?: undefined; change: HistoryEntry };

function inOrder(threads: Thread[], changes: HistoryEntry[]): Item[] {
  const items: Item[] = [
    ...changes.map((change) => ({ change })),
    ...threads.map((thread) => ({ thread })),
  ];
  if (changes.length === 0 || threads.length === 0) return items;
  return items.sort((a, b) => startOf(a) - startOf(b));
}

const startOf = ({ thread, change }: Item) =>
  timeOf(thread ? (thread.first ?? thread.replies[0]) : change);
const endOf = ({ thread, change }: Item) =>
  timeOf(thread ? (thread.replies.at(-1) ?? thread.first!) : change);

function timeOf(entry: Comment | HistoryEntry) {
  // Jira does not have it yet, and its clock can be ahead of the one here.
  return "isWaiting" in entry && entry.isWaiting ? Infinity : Date.parse(entry.created);
}

/** How many items come before the latest ones. A new reply also keeps its older thread in sight. */
function countOlder(items: Item[]) {
  const first = items.at(-LATEST);
  if (!first) return 0;
  const start = startOf(first);
  return items.findIndex((item) => item === first || endOf(item) >= start);
}

function useOlder(details: IssueDetails, spot: Spot, onLeave: () => void) {
  const account = useAccount();
  const { id, comments, detailsFrom, updated } = details;
  const { edits } = details.ownComments;
  const section = useRef<HTMLElement>(null);
  const [loaded, setLoaded] = useState<Comment[]>();
  /** The version of the issue that `loaded` belongs to. */
  const [loadedFrom, setLoadedFrom] = useState<string | null>();
  const [error, setError] = useState<string>();
  const [isLoading, setLoading] = useState(false);
  /** Whether the user wants to see more than the latest changes. */
  const [isExpanded, setExpanded] = useState(spot.hasOlderChanges ?? false);
  const latestRequest = useRef(0);
  /**
   * The changes that have arrived in Jira. Until `loaded` is loaded again, they stay visible.
   * `count` is another one after each that is no longer waiting.
   */
  const [settled, setSettled] = useState({
    from: edits,
    detailsFrom,
    edits: [] as CommentText[],
    count: 0,
  });
  if (settled.from !== edits || settled.detailsFrom !== detailsFrom) {
    const gone = settled.from.filter((edit) => !edits.some(({ id }) => id === edit.id));
    // Without a new version, the user has taken them back or Jira has refused them. A conflict
    // brings one as well, so its text also stays until then.
    const hasArrived = settled.detailsFrom !== detailsFrom;
    setSettled({
      from: edits,
      detailsFrom,
      edits: hasArrived ? [...settled.edits, ...gone] : settled.edits,
      count: settled.count + gone.length,
    });
  }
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
      const all = await allComments(account, id);
      if (!isLatest()) return {};
      keepPlace();
      setLoaded(all);
      setLoadedFrom(detailsFrom);
      setSettled((settled) => ({ ...settled, edits: [] }));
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
  }, [detailsFrom, settled.count]);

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
  const changed = new Map([...settled.edits, ...edits].map(({ id, body }) => [id, body]));
  const older = (loaded ?? [])
    .filter(({ id, created }) => !known.has(id) && Date.parse(created) <= first)
    .flatMap((comment) => {
      const body = changed.get(comment.id);
      if (body === undefined) return comment;
      return body === null ? [] : { ...comment, body, updated };
    });
  const isComplete = loadedFrom === detailsFrom;
  return { section, older, isComplete, error, isLoading, load, isExpanded, expand, keepPlace };
}
