import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef } from "react";
import type { Issue, StatusCategory } from "./backend";
import { shortDate } from "./dates";
import { StatusIcon } from "./StatusIcon";

const ROW_HEIGHT = 32;

export interface IssueGroup {
  /** Groups without a title show only their issues. */
  title?: string;
  issues: Issue[];
}

const GROUPS: [StatusCategory, string][] = [
  ["inProgress", "In progress"],
  ["toDo", "To do"],
  ["done", "Done"],
];

export function groupByStatus(issues: Issue[]): IssueGroup[] {
  return GROUPS.map(([category, title]) => ({
    title,
    issues: issues.filter((issue) => issue.statusCategory === category),
  })).filter((group) => group.issues.length > 0);
}

interface Props {
  /** The start of every row ID, see `rowId`. */
  id: string;
  label: string;
  groups: IssueGroup[];
  selectedId: string | undefined;
  onOpen: (id: string) => void;
  /** Takes the keyboard focus whenever this becomes true. */
  isFocused?: boolean;
}

/** Lets a search field point screen readers to the selected row. */
export const rowId = (listId: string, issueId: string) => `${listId}-${issueId}`;

/** Renders only the visible rows, so thousands of issues stay fast. */
export function IssueList({ id, label, groups, selectedId, onOpen, isFocused }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const rows = useMemo(
    () =>
      groups.flatMap(({ title, issues }) => [
        ...(title ? [{ title, count: issues.length }] : []),
        ...issues,
      ]),
    [groups],
  );
  const keyWidth = useMemo(
    () => Math.max(0, ...groups.map(({ issues }) => longestKey(issues))),
    [groups],
  );
  const selectedRow = rows.findIndex((row) => "id" in row && row.id === selectedId);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  useEffect(() => {
    if (selectedRow < 0) return;
    // Selecting the first issue also shows the group title above it.
    virtualizer.scrollToIndex(selectedRow === 1 ? 0 : selectedRow);
  }, [virtualizer, selectedRow]);

  useEffect(() => {
    if (isFocused) scroller.current?.focus();
  }, [isFocused]);

  return (
    <div
      ref={scroller}
      id={id}
      className="list"
      role="listbox"
      aria-label={label}
      aria-activedescendant={selectedId && rowId(id, selectedId)}
      tabIndex={0}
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
          const style = { transform: `translateY(${start}px)`, height: ROW_HEIGHT };
          return "title" in row ? (
            <div key={row.title} className="row group" role="presentation" style={style}>
              {row.title} <span className="muted">{row.count}</span>
            </div>
          ) : (
            <div
              key={row.id}
              id={rowId(id, row.id)}
              className="row"
              role="option"
              aria-selected={row.id === selectedId}
              style={style}
              onClick={() => onOpen(row.id)}
            >
              <StatusIcon category={row.statusCategory} name={row.status} />
              <span className="key muted">{row.key}</span>
              <span className="summary">{row.summary}</span>
              <span className="priority muted">{row.priority}</span>
              <time className="muted" dateTime={row.updated}>
                {shortDate(row.updated)}
              </time>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function longestKey(issues: Issue[]) {
  return issues.reduce((longest, issue) => Math.max(longest, issue.key.length), 0);
}
