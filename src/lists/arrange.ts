import type { Column, Issue, ListId, Priority, Status } from "../backend";
import type { IssueGroup } from "./IssueList";
import { statusKey } from "./statusOrder";

/**
 * "opened" is the order in which the user has opened the issues, "jira" the one of a board or of a
 * filter that is saved in Jira.
 */
export type Sort = "opened" | "jira" | "updated" | "priority" | "key" | "due";
export type Grouping = "status" | "assignee" | "priority" | "none";

export interface Arrangement {
  sort: Sort;
  /** Only for rows. The columns of a board are its groups. */
  group: Grouping;
  /** Shows a project as a board. */
  isBoard?: boolean;
}

/** Places what has an order of its own. What comes first has the smallest number. */
export interface Rank {
  /** The highest one comes first. */
  priority: (priority: Priority) => number;
  status: (status: Status) => number;
  /** Only for the board of a project, whose columns are its statuses. */
  column: (column: Column) => number;
}

/** How a page is arranged, and how the user changes that. */
export interface Arranging {
  arrangement: Arrangement;
  onArrange: (arrangement: Arrangement) => void;
  /** Changes between rows and columns. Missing when the list cannot be a board. */
  onSwitchLayout?: () => void;
}

export function defaultArrangement({ kind }: ListId): Arrangement {
  if (kind === "recent") return { sort: "opened", group: "none" };
  if (kind === "filter") return { sort: "jira", group: "none" };
  // The page of a board has columns instead. This is for its rows on a dashboard.
  if (kind === "board") return { sort: "jira", group: "status" };
  return { sort: "updated", group: "status" };
}

export const isSameArrangement = (a: Arrangement | undefined, b: Arrangement | undefined) =>
  a?.sort === b?.sort && a?.group === b?.group && !a?.isBoard === !b?.isBoard;

/** Whether the list comes in this order already. */
const isGiven = (sort: Sort): sort is "opened" | "jira" => sort === "opened" || sort === "jira";

/** Issues with the same value keep their order. */
export const sortIssues = (issues: Issue[], sort: Sort, rank: Rank) =>
  isGiven(sort) ? issues : sortBy(issues, (issue) => valueOf(issue, sort, rank));

export function arrange(issues: Issue[], { sort, group }: Arrangement, rank: Rank): IssueGroup[] {
  const sorted = sortIssues(issues, sort, rank);
  if (group === "none") return [{ key: "all", issues: sorted }];

  const groups = new Map<string, OrderedGroup>();
  for (const issue of sorted) {
    const own = groupOf(issue, group, rank);
    const known = groups.get(own.key);
    if (known) known.issues.push(issue);
    else groups.set(own.key, { ...own, issues: [issue] });
  }
  return [...groups.values()].sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

/** Names where the issue stands. It is different once an edit has moved the issue. */
export function placeOf(issue: Issue, { sort, group, isBoard }: Arrangement, rank: Rank) {
  const { key } = groupOf(issue, isBoard ? "none" : group, rank);
  return sort === "priority" || sort === "due" ? `${key} ${valueOf(issue, sort, rank)}` : key;
}

/** Those with the same value keep their order. */
export function sortBy<T>(items: T[], value: (item: T) => number | string) {
  return items
    .map((item) => ({ item, value: value(item) }))
    .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0))
    .map(({ item }) => item);
}

function valueOf(issue: Issue, sort: Exclude<Sort, "opened" | "jira">, rank: Rank) {
  switch (sort) {
    case "updated":
      return -Date.parse(issue.updated);
    case "priority":
      return issue.priority ? rank.priority(issue.priority) : Infinity;
    case "due":
      return issue.due ? Date.parse(issue.due) : Infinity;
    case "key": {
      // TEA-9 comes before TEA-10.
      const [project, number] = issue.key.split("-");
      return `${project} ${number.padStart(10, "0")}`;
    }
  }
}

interface OrderedGroup extends IssueGroup {
  title: string;
  order: number;
}

/** Statuses and priorities count as the same when their names are, like in the filter. */
function groupOf(issue: Issue, group: Grouping, rank: Rank): Omit<OrderedGroup, "issues"> {
  const { status, assignee, priority } = issue;
  switch (group) {
    case "status": {
      const { name, category } = status;
      return { key: statusKey(status), title: name, category, order: rank.status(status) };
    }
    case "assignee":
      return assignee
        ? { key: assignee.id, title: assignee.name, person: assignee, order: issue.isMine ? 0 : 1 }
        : { key: "", title: "Unassigned", person: null, order: 2 };
    case "priority":
      if (priority) {
        const { name } = priority;
        return { key: `priority ${name}`, title: name, order: rank.priority(priority) };
      }
      return issue.isComplete
        ? { key: "", title: "No priority", order: Infinity }
        : { key: "unknown", title: "Priority not loaded yet", order: Infinity };
    case "none":
      return { key: "all", title: "", order: 0 };
  }
}
