import type { Column, Issue, ListField, ListId, Priority, Status } from "../backend";
import { entriesIn, nothingIn, orderIn } from "../shared/listFields";
import type { IssueGroup } from "./IssueList";
import { statusKey } from "./statusOrder";

const SORTS = ["opened", "jira", "updated", "priority", "key", "due"] as const;
const GROUPINGS = ["status", "assignee", "priority", "none"] as const;
const LANE_GROUPINGS = ["assignee", "priority", "none", "epic", "jira"] as const;

/**
 * "opened" is the order in which the user has opened the issues, "jira" the one of a board, a query or
 * a filter that is saved in Jira.
 */
export type Sort = (typeof SORTS)[number] | ByField;
export type Grouping = (typeof GROUPINGS)[number] | ByField;
/** How a board is divided into lanes. "jira" is what Jira does. */
export type LaneGrouping = (typeof LANE_GROUPINGS)[number] | ByField;
/** By a field that the user has chosen for lists, with its ID. */
export type ByField = `field:${string}`;

export const byField = ({ id }: ListField): ByField => `field:${id}`;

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

/** How a board is divided into lanes, and how the user changes that. */
export interface Laning {
  by: LaneGrouping;
  /** Whether Jira has swimlanes for the board. */
  hasSwimlanes: boolean;
  onChange: (by: LaneGrouping) => void;
}

export function defaultArrangement({ kind }: ListId): Arrangement {
  if (kind === "recent") return { sort: "opened", group: "none" };
  if (kind === "filter" || kind === "query") return { sort: "jira", group: "none" };
  // The page of a board has columns instead. This is for its rows on a dashboard.
  if (kind === "board") return { sort: "jira", group: "status" };
  return { sort: "updated", group: "status" };
}

export const isSameArrangement = (a: Arrangement | undefined, b: Arrangement | undefined) =>
  a?.sort === b?.sort && a?.group === b?.group && !a?.isBoard === !b?.isBoard;

export const isByField = (by: Sort | LaneGrouping | Grouping): by is ByField =>
  by.startsWith("field:");

const isOneOf = (known: readonly string[], by: unknown) =>
  typeof by === "string" && (by.startsWith("field:") || known.includes(by));

/** A newer version can have saved one that this version does not know. */
export const isArrangement = ({ sort, group, isBoard = false }: Arrangement) =>
  isOneOf(SORTS, sort) && isOneOf(GROUPINGS, group) && typeof isBoard === "boolean";
export const isLaneGrouping = (by: string | null): by is LaneGrouping =>
  isOneOf(LANE_GROUPINGS, by);

/** Whether the list comes in this order already. */
const isGiven = (sort: Sort): sort is "opened" | "jira" => sort === "opened" || sort === "jira";

/** The user can have removed the field from lists since then. */
export const findField = (by: Sort | LaneGrouping | Grouping, fields: ListField[]) =>
  fields.find((field) => byField(field) === by);

type GroupBy = Exclude<Grouping, ByField> | ListField;

const resolve = (group: Grouping, fields: ListField[]): GroupBy =>
  isByField(group) ? (findField(group, fields) ?? "none") : group;

/** Issues with the same value keep their order. */
export function sortIssues(issues: Issue[], sort: Sort, rank: Rank, fields: ListField[] = []) {
  const field = findField(sort, fields);
  if (field) return sortBy(issues, (issue) => orderIn(issue, field));
  if (isGiven(sort) || isByField(sort)) return issues;
  return sortBy(issues, (issue) => valueOf(issue, sort, rank));
}

/** `fields` are those that the user has chosen for lists. */
export function arrange(
  issues: Issue[],
  { sort, group }: Arrangement,
  rank: Rank,
  fields: ListField[] = [],
): IssueGroup[] {
  const sorted = sortIssues(issues, sort, rank, fields);
  const by = resolve(group, fields);
  if (by === "none") return [{ key: "all", issues: sorted }];

  const groups = new Map<string, OrderedGroup>();
  for (const issue of sorted) {
    const own = groupOf(issue, by, rank);
    const known = groups.get(own.key);
    if (known) known.issues.push(issue);
    else groups.set(own.key, { ...own, issues: [issue] });
  }
  return [...groups.values()].sort(
    (a, b) => a.order - b.order || a.title.localeCompare(b.title, undefined, { numeric: true }),
  );
}

/** Names where the issue stands. It is different once an edit has moved the issue. */
export function placeOf(
  issue: Issue,
  { sort, group, isBoard }: Arrangement,
  rank: Rank,
  fields: ListField[] = [],
) {
  const { key } = groupOf(issue, isBoard ? "none" : resolve(group, fields), rank);
  const sortField = findField(sort, fields);
  if (sortField) return `${key} ${orderIn(issue, sortField)}`;
  return sort === "priority" || sort === "due" ? `${key} ${valueOf(issue, sort, rank)}` : key;
}

/** Those with the same value keep their order. */
export function sortBy<T>(items: T[], value: (item: T) => number | string) {
  return items
    .map((item) => ({ item, value: value(item) }))
    .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0))
    .map(({ item }) => item);
}

function valueOf(issue: Issue, sort: Exclude<Sort, "opened" | "jira" | ByField>, rank: Rank) {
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

/** Issues with the same values are together, whatever their order is. */
function groupIn(issue: Issue, field: ListField): Omit<OrderedGroup, "issues"> {
  const entries = entriesIn(issue, field);
  if (!entries) return { key: "unknown", title: `${field.name} not loaded yet`, order: Infinity };
  if (entries.length === 0) {
    const { name, person } = nothingIn(field);
    return { key: "", title: name, person, order: Infinity };
  }
  // Two people can have the same name.
  const sorted = [...entries].sort(
    (a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
  );
  const [first, ...more] = sorted;
  return {
    key: `field ${sorted.map(({ key }) => key).join("\n")}`,
    title: sorted.map(({ name }) => name).join(", "),
    person: more.length === 0 ? first.person : undefined,
    order: field.type === "number" ? Number(first.name) : 0,
  };
}

/** Statuses and priorities count as the same when their names are, like in the filter. */
function groupOf(issue: Issue, by: GroupBy, rank: Rank): Omit<OrderedGroup, "issues"> {
  if (typeof by === "object") return groupIn(issue, by);
  const { status, assignee, priority } = issue;
  switch (by) {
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
