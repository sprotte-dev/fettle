import { useVirtualizer } from "@tanstack/react-virtual";
import {
  memo,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  type MouseEvent,
  type RefObject,
} from "react";
import type { Issue, Person, StatusCategory } from "../backend";
import { Avatar, PersonName } from "../shared/Avatar";
import { shortDate, shortDay } from "../shared/dates";
import { FlagIcon } from "../shared/FlagIcon";
import { ChevronIcon, TickIcon } from "../shared/icons";
import { isForTab } from "../shared/keys";
import { ListValues } from "../shared/ListValues";
import { rowId } from "../shared/Palette";
import { StatusIcon } from "../shared/StatusIcon";
import { tip } from "../shared/Tooltip";
import "./IssueList.css";

export const ROW_HEIGHT = 32;

export interface IssueGroup {
  /** Different for every group, unlike the title. */
  key: string;
  /** Groups without a title show only their issues. */
  title?: string;
  /** Only for a status. */
  category?: StatusCategory;
  /** Only for people. `null` for the issues without one. */
  person?: Person | null;
  issues: Issue[];
}

interface Props {
  /** The start of every row ID, see `rowId`. */
  id: string;
  label: string;
  groups: IssueGroup[];
  /** The keys of the groups that show only their title. */
  collapsed?: string[];
  /** Collapses or expands a group. Without it, the titles are no buttons. */
  onToggle?: (key: string) => void;
  selected: Issue | undefined;
  /** The issues with a tick, by ID. */
  ticked?: ReadonlyMap<string, Issue>;
  /** Ticks an issue or takes the tick away, or ticks everything up to it. */
  onTick?: (issue: Issue, isRange: boolean) => void;
  /** Where the selected issue stands. Whenever this changes, it scrolls into sight. */
  place?: string;
  /** Shown as the one a menu belongs to. */
  marked?: Issue;
  onOpen: (issue: Issue, inTab: boolean) => void;
  /** `field` is what `data-field` says, see `usePickField`. */
  onPick?: (field: string, issue: Issue, anchor: Element) => void;
  onMenu?: (issue: Issue, point: { x: number; y: number }) => void;
  showsAssignee?: boolean;
  /** Instead of the last update. */
  showsDue?: boolean;
  scroller?: RefObject<HTMLDivElement | null>;
  /** Where the list was scrolled to when it was last on the screen. Without it, the selected issue
   * is in sight. */
  offset?: number;
  /** Whenever this changes, the selected issue scrolls into sight. */
  reveal?: unknown;
  onScroll?: (offset: number) => void;
}

/** Renders only the visible rows, so thousands of issues stay fast. */
export function IssueList(props: Props) {
  const { id, label, groups, collapsed, onToggle, selected, marked, onOpen, onPick, onMenu } =
    props;
  const { ticked, onTick, showsAssignee, showsDue } = props;
  const ownScroller = useRef<HTMLDivElement>(null);
  const scroller = props.scroller ?? ownScroller;
  const rows = useMemo(
    () =>
      groups.flatMap(({ key, title, category, person, issues }) => [
        ...(title ? [{ key, title, category, person, count: issues.length }] : []),
        ...(collapsed?.includes(key) ? [] : issues),
      ]),
    [groups, collapsed],
  );
  const keyWidth = useMemo(
    () => Math.max(0, ...groups.map(({ issues }) => longestKey(issues))),
    [groups],
  );
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    initialOffset: props.offset,
  });

  const place = selected && `${selected.id} ${props.place}`;
  const shown = useRef(props.offset === undefined ? undefined : { place, reveal: props.reveal });
  // Does not depend on the rows, because a sync must not scroll the list away from the user.
  const scrollToSelected = useEffectEvent(() => {
    const index = rows.findIndex((row) => "id" in row && row.id === selected?.id);
    if (index < 0) return;
    // Selecting the first issue also shows the group titles above it, if there is space for them.
    const isFirst = rows.findIndex((row) => "id" in row) === index;
    const hasSpace = (index + 1) * ROW_HEIGHT <= scroller.current!.clientHeight;
    virtualizer.scrollToIndex(isFirst && hasSpace ? 0 : index);
  });
  useEffect(() => {
    // A list that comes back stays where the user has left it.
    if (place === shown.current?.place && props.reveal === shown.current?.reveal) return;
    shown.current = { place, reveal: props.reveal };
    scrollToSelected();
  }, [place, props.reveal]);

  function find({ target }: MouseEvent) {
    const row = target instanceof Element && target.closest("[data-issue]");
    if (!row) return;
    return rows.find((other) => "id" in other && other.id === row.getAttribute("data-issue")) as
      | Issue
      | undefined;
  }

  function onClick(event: MouseEvent) {
    const issue = find(event);
    if (!issue) return;
    if (isForTab(event)) return onOpen(issue, true);
    const isTick = (event.target as Element).closest(".tick") !== null;
    if (onTick && (isTick || event.shiftKey)) {
      scroller.current?.focus();
      return onTick(issue, event.shiftKey);
    }
    const field = (event.target as Element).closest("[data-field]");
    if (field && onPick) onPick(field.getAttribute("data-field")!, issue, field);
    else onOpen(issue, false);
  }

  function onContextMenu(event: MouseEvent) {
    const issue = find(event);
    if (!issue || !onMenu) return;
    event.preventDefault();
    onMenu(issue, { x: event.clientX, y: event.clientY });
  }

  return (
    <div
      ref={scroller}
      id={id}
      className={showsAssignee ? "list with-assignee" : "list"}
      role="listbox"
      aria-label={label}
      aria-multiselectable={onTick && true}
      data-ticking={!!ticked?.size || undefined}
      aria-activedescendant={selected && rowId(id, selected.id)}
      tabIndex={0}
      // Otherwise, a click with Shift selects text.
      onMouseDown={(event) => onTick && event.shiftKey && event.preventDefault()}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onScroll={(event) => props.onScroll?.(event.currentTarget.scrollTop)}
    >
      <div
        style={{
          height: virtualizer.getTotalSize(),
          // "ch" is the width of a zero, and capital letters are wider.
          ["--key-width" as string]: `${keyWidth * 1.25}ch`,
        }}
      >
        {virtualizer.getVirtualItems().map(({ index, start }) => {
          const row = rows[index];
          return "title" in row ? (
            <GroupTitle
              key={`group ${row.key}`}
              title={row.title}
              count={row.count}
              category={row.category}
              person={row.person}
              start={start}
              isCollapsed={collapsed?.includes(row.key)}
              onToggle={
                onToggle &&
                (() => {
                  onToggle(row.key);
                  scroller.current?.focus();
                })
              }
            />
          ) : (
            <Row
              key={row.id}
              id={rowId(id, row.id)}
              issue={row}
              start={start}
              isSelected={row.id === selected?.id}
              isMarked={row.id === marked?.id}
              isTicked={onTick && !!ticked?.has(row.id)}
              showsAssignee={showsAssignee}
              showsDue={showsDue}
            />
          );
        })}
      </div>
    </div>
  );
}

interface GroupTitleProps extends Pick<IssueGroup, "category" | "person"> {
  title: string;
  count: number;
  start: number;
  isCollapsed?: boolean;
  onToggle?: () => void;
}

function GroupTitle({ title, count, category, person, start, ...props }: GroupTitleProps) {
  const { isCollapsed, onToggle } = props;
  const style = { transform: `translateY(${start}px)`, height: ROW_HEIGHT };
  const content = <GroupName {...{ title, count, category, person }} />;
  if (!onToggle) {
    return (
      <div className="row group" role="presentation" style={style}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      className="row group"
      // The list keeps the focus, and a key does the same.
      tabIndex={-1}
      aria-expanded={!isCollapsed}
      style={style}
      onClick={onToggle}
    >
      {content}
      <ChevronIcon />
    </button>
  );
}

export function GroupName({
  title,
  count,
  category,
  person,
}: Pick<GroupTitleProps, "title" | "count" | "category" | "person">) {
  return (
    <>
      {category && <StatusIcon status={{ name: title, category }} />}
      {person !== undefined && <Avatar person={person} />}
      {title} <span className="muted">{count}</span>
    </>
  );
}

interface RowProps {
  id: string;
  issue: Issue;
  start: number;
  isSelected: boolean;
  isMarked: boolean;
  /** Missing in a list without ticks. */
  isTicked?: boolean;
  showsAssignee?: boolean;
  showsDue?: boolean;
}

/** Moving the selection or ticking an issue renders only the rows that it concerns. */
const Row = memo(function Row({ id, issue, start, ...props }: RowProps) {
  const { status, assignee, priority } = issue;
  return (
    <div
      id={id}
      className="row"
      role="option"
      aria-selected={props.isSelected}
      aria-checked={props.isTicked}
      data-issue={issue.id}
      data-marked={props.isMarked || undefined}
      style={{ transform: `translateY(${start}px)`, height: ROW_HEIGHT }}
    >
      {props.isTicked !== undefined && (
        <span className="tick" aria-hidden="true">
          <TickIcon />
        </span>
      )}
      <span className="status" data-field="status" {...tip(status.name, "status")}>
        <StatusIcon status={status} isNamed />
      </span>
      <span className="key muted">{issue.key}</span>
      <span className="summary">
        {issue.isFlagged && <FlagIcon />}
        {issue.summary}
      </span>
      <span className="others muted">
        <ListValues issue={issue} />
      </span>
      {props.showsAssignee && (
        <span className="assignee muted">
          <span data-field="assignee" {...tip(assignee?.name ?? "Unassigned", "assignee")}>
            <PersonName person={assignee} none="Unassigned" />
          </span>
        </span>
      )}
      <span className="priority muted">
        {priority && (
          <span data-field="priority" {...tip(priority.name, "priority")}>
            {priority.name}
          </span>
        )}
      </span>
      {props.showsDue ? (
        <time className="muted" dateTime={issue.due ?? undefined}>
          {issue.due && shortDay(issue.due)}
        </time>
      ) : (
        <time className="muted" dateTime={issue.updated}>
          {shortDate(issue.updated)}
        </time>
      )}
    </div>
  );
});

function longestKey(issues: Issue[]) {
  return issues.reduce((longest, issue) => Math.max(longest, issue.key.length), 0);
}
