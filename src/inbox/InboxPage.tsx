import { memo, use, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  markEvents,
  type InboxItem,
  type Issue,
  type ListState,
  type SyncStatus,
} from "../backend";
import { defaultArrangement } from "../lists/arrange";
import { EmptyList } from "../lists/ListPage";
import { useSelection } from "../lists/useSelection";
import { useActions, useProvide } from "../shared/actions";
import { Avatar } from "../shared/Avatar";
import { FlagIcon } from "../shared/FlagIcon";
import { fullDate, shortDate } from "../shared/dates";
import { HoverPreview } from "../shared/HoverPreview";
import { ReadIcon } from "../shared/icons";
import { IssuePreview } from "../shared/IssuePreview";
import { isFocusFree, isForTab } from "../shared/keys";
import { Message, Page } from "../shared/Page";
import { rowId } from "../shared/Palette";
import { MemoryContext, useStored } from "../shared/saved";
import { ToolbarSwitch } from "../shared/ToolbarSwitch";
import { ActionButton, tip } from "../shared/Tooltip";
import { describe, isUnread, latestNews, quoteOf, sectionOf, sentence, type Section } from "./news";
import "./InboxPage.css";

const ID = "inbox";
const SCROLL = `scroll:${ID}`;
const ARRANGEMENT = defaultArrangement({ kind: "inbox" });

const SECTIONS: [Section, string][] = [
  ["forUser", "For you"],
  ["others", "Also changed"],
  ["read", "Earlier"],
];

interface Props {
  title: string;
  /** Missing while they are read. */
  items: InboxItem[] | undefined;
  /** Why they could not be read. */
  error: string | undefined;
  state: ListState | undefined;
  /** Can also be an issue without news. */
  openId: string | undefined;
  /** The issue whose menu is open. */
  marked: Issue | undefined;
  sync: SyncStatus | undefined;
}

/** What others have done lately, with one row per issue. */
export const InboxPage = memo(function InboxPage({
  title,
  items: saved,
  error,
  state,
  openId,
  marked,
  sync,
}: Props) {
  const items = error === undefined ? saved : undefined;
  const actions = useActions();
  const { account, places } = use(MemoryContext);
  const scroller = useRef<HTMLDivElement>(null);
  const [isPreviewing, setPreviewing] = useState(false);
  const [shown, setShown] = useStored("inbox");
  const onlyUnread = shown === "unread";
  const { sections, tidyUp, forgetRead } = useSections(items, onlyUnread);
  const ordered = useMemo(
    () => sections.flatMap(({ items }) => items.map(({ issue }) => issue)),
    [sections],
  );
  const { selected, move } = useSelection(ID, ordered, undefined, ARRANGEMENT, openId);
  const isOpen = openId !== undefined;
  const hasRows = ordered.length > 0;
  const unread = items?.filter(isUnread) ?? [];

  // Also when the open issue closes, so that the arrow keys work again.
  useEffect(() => {
    if (!actions.shell.isActive()) return;
    if (hasRows && isFocusFree(isOpen)) scroller.current?.focus();
  }, [actions.shell, isOpen, hasRows, onlyUnread]);

  useEffect(() => {
    if (hasRows) scroller.current!.scrollTop = (places.get(SCROLL) as number | undefined) ?? 0;
  }, [hasRows, places]);

  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedId === undefined) return;
    document.getElementById(rowId(ID, selectedId))?.scrollIntoView({ block: "nearest" });
  }, [selectedId, onlyUnread]);

  const find = (id: string | null) => items?.find(({ issue }) => issue.id === id);

  function quoteFor({ id }: Issue) {
    const item = find(id);
    return item && quoteOf(item);
  }
  const commentOf = (issue: Issue) => quoteFor(issue)?.commentId;

  function toggleRead({ id }: Issue) {
    const item = find(id);
    if (!item) return;
    return () => {
      const { events } = item;
      const isRead = isUnread(item);
      // One is enough to bring the issue back.
      const ids = isRead
        ? events.map(({ id }) => id)
        : [(events.findLast(({ isForUser }) => isForUser) ?? events.at(-1)!).id];
      actions.shell.tell(markEvents(account, ids, isRead));
    };
  }

  async function readAll() {
    await markEvents(
      account,
      unread.flatMap(({ events }) => events.map(({ id }) => id)),
      true,
    );
    tidyUp();
  }

  function switchUnread() {
    forgetRead();
    setShown(onlyUnread ? "all" : "unread");
  }

  useProvide("view", {
    selected,
    move: (to) => {
      const issue = move(to);
      // At the end of the list, it is still the same one.
      if (issue && isOpen && issue.id !== openId)
        actions.shell.open(issue, false, commentOf(issue));
    },
    commentOf,
    preview: selected && (() => setPreviewing(!isPreviewing)),
    toggleRead,
    readAll: unread.length > 0 ? () => actions.shell.tell(readAll()) : undefined,
    switchUnread,
    leave: isPreviewing ? () => setPreviewing(false) : undefined,
    focus: () => scroller.current?.focus(),
  });

  const issueAt = ({ target }: MouseEvent) =>
    find((target as Element).closest("[data-issue]")?.getAttribute("data-issue") ?? null)?.issue;

  function content() {
    if (error !== undefined) return <Message title="Your inbox could not be read" text={error} />;
    if (!items) return null;
    if (items.length === 0) {
      return <EmptyList list={{ kind: "inbox" }} state={state} sync={sync} />;
    }
    if (!hasRows) {
      return <Message title="Nothing unread" text="New changes appear here by themselves." />;
    }
    return (
      <div
        ref={scroller}
        id={ID}
        className="inbox-list"
        role="listbox"
        aria-label={title}
        aria-activedescendant={selected && rowId(ID, selected.id)}
        tabIndex={0}
        onClick={(event) => {
          const issue = issueAt(event);
          if (!issue) return;
          if (isForTab(event)) actions.shell.openInTab(issue, commentOf(issue));
          else actions.shell.open(issue, false, commentOf(issue));
        }}
        onContextMenu={(event) => {
          const issue = issueAt(event);
          if (!issue) return;
          event.preventDefault();
          actions.shell.showMenu(issue, { x: event.clientX, y: event.clientY });
        }}
        onScroll={(event) => places.set(SCROLL, event.currentTarget.scrollTop)}
      >
        {sections.map(({ section, name, items }) => (
          <div key={section} role="group" aria-label={name}>
            <h2>
              {name} <span className="muted">{items.length}</span>
            </h2>
            {items.map((item) => (
              <Row
                key={item.issue.id}
                item={item}
                isSelected={item.issue.id === selectedId}
                isMarked={item.issue.id === marked?.id}
              />
            ))}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Page
      title={title}
      state={state}
      buttons={
        <>
          <ToolbarSwitch
            label="Show"
            action="switchUnread"
            options={[
              { name: "All", tip: "Show all", isShown: !onlyUnread },
              { name: "Unread", tip: "Show only unread", isShown: onlyUnread },
            ]}
          />
          <ActionButton action="readAll">
            <ReadIcon />
          </ActionButton>
        </>
      }
    >
      {content()}
      {isPreviewing && !isOpen && selected ? (
        <IssuePreview
          issue={selected}
          quote={quoteFor(selected)}
          findAnchor={() => document.getElementById(rowId(ID, selected.id))}
        />
      ) : (
        <HoverPreview page={scroller} issues={ordered} openId={openId} quoteFor={quoteFor} />
      )}
    </Page>
  );
});

/**
 * The issues below their headings. One that the user reads stays where it is until they leave the
 * inbox or tidy up, so that nothing moves away while they go through the news. That is also why
 * `onlyUnread` leaves out just the section of those that were read before.
 */
function useSections(items: InboxItem[] | undefined, onlyUnread: boolean) {
  const [kept, setKept] = useState<ReadonlyMap<string, Section>>(new Map());
  /** Until everything is read, which takes the database a moment. */
  const [isTidying, setTidying] = useState(false);
  const placed = useMemo(
    () =>
      (items ?? []).map((item) => {
        const section = sectionOf(item);
        return {
          item,
          section: section === "read" ? (kept.get(item.issue.id) ?? section) : section,
        };
      }),
    [items, kept],
  );
  const moved = placed.filter(
    ({ item, section }) => section !== "read" && kept.get(item.issue.id) !== section,
  );
  if (isTidying) {
    if (moved.length === 0) setTidying(false);
  } else if (moved.length > 0) {
    setKept(
      new Map([...kept, ...moved.map(({ item, section }) => [item.issue.id, section] as const)]),
    );
  }

  const sections = useMemo(
    () =>
      SECTIONS.map(([section, name]) => ({
        section,
        name,
        items: placed.filter((other) => other.section === section).map(({ item }) => item),
      })).filter(({ section, items }) => items.length > 0 && !(onlyUnread && section === "read")),
    [placed, onlyUnread],
  );
  const forgetRead = () => setKept(new Map());
  function tidyUp() {
    forgetRead();
    setTidying(true);
  }
  return { sections, tidyUp, forgetRead };
}

interface RowProps {
  item: InboxItem;
  isSelected: boolean;
  isMarked: boolean;
}

const Row = memo(function Row({ item, isSelected, isMarked }: RowProps) {
  const { issue } = item;
  const events = latestNews(item);
  const pieces = describe(events);
  const { created } = events.at(-1)!;
  return (
    <div
      id={rowId(ID, issue.id)}
      className={isUnread(item) ? "news-row unread" : "news-row"}
      role="option"
      aria-selected={isSelected}
      data-issue={issue.id}
      data-marked={isMarked || undefined}
    >
      <span className="dot" role="img" aria-label={isUnread(item) ? "Unread" : undefined} />
      <Avatar person={pieces[0].person} />
      <span className="key muted">{issue.key}</span>
      <span className="summary">
        {issue.isFlagged && <FlagIcon />}
        {issue.summary}
      </span>
      <time className="muted" dateTime={created} {...tip(fullDate(created))}>
        {shortDate(created)}
      </time>
      <span className="what">{sentence(pieces)}</span>
    </div>
  );
});
