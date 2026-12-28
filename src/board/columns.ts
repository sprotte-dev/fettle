import type { Column, Issue, Transition } from "../backend";
import type { Side } from "../shared/actions";

export interface FilledColumn {
  column: Column;
  issues: Issue[];
}

/** Where a card is. */
export interface Position {
  column: number;
  index: number;
}

/**
 * Sorts the issues into the columns and keeps their order. A column without statuses is left out,
 * and so is an issue whose status is in no column. `moved` has the columns of cards that Jira does
 * not know about yet, by issue ID.
 */
export function fillColumns(
  columns: Column[],
  issues: Issue[],
  moved: Map<string, Column>,
): FilledColumn[] {
  const filled = columns
    .filter(({ statusIds }) => statusIds.length > 0)
    .map((column): FilledColumn => ({ column, issues: [] }));
  const byStatus = new Map(
    filled.flatMap((target) => target.column.statusIds.map((id) => [id, target] as const)),
  );
  for (const issue of issues) {
    const statusId = moved.get(issue.id)?.statusIds[0] ?? issue.status.id;
    byStatus.get(statusId)?.issues.push(issue);
  }
  return filled;
}

export function findCard(columns: FilledColumn[], id: string | undefined): Position | undefined {
  for (const [column, { issues }] of columns.entries()) {
    const index = issues.findIndex((issue) => issue.id === id);
    if (index >= 0) return { column, index };
  }
}

/** The closest column with cards on that side. */
export function nextFilled(columns: FilledColumn[], from: number, side: Side) {
  const step = side === "left" ? -1 : 1;
  for (let column = from + step; column in columns; column += step) {
    if (columns[column].issues.length > 0) return column;
  }
}

/** The status changes that bring the issue into the column. */
export const waysInto = (column: Column, issue: Issue, transitions: Transition[]) =>
  transitions.filter(({ to }) => to.id !== issue.status.id && column.statusIds.includes(to.id));
