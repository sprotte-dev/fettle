// The order and the groups of a list.
import type { Issue, ListId, Priority } from "../backend";
import type { IssueGroup } from "./IssueList";

/**
 * "opened" is the order in which the user has opened the issues, "jira" the one of a filter that is
 * saved in Jira.
 */
export type Sort = "opened" | "jira" | "updated" | "priority" | "key" | "due";
export type Grouping = "status" | "assignee" | "priority" | "none";

export interface Arrangement {
  sort: Sort;
  group: Grouping;
}

/** Places a priority. The highest one has the smallest number. */
export type Rank = (priority: Priority) => number;

export function defaultArrangement({ kind }: ListId): Arrangement {
  if (kind === "recent") return { sort: "opened", group: "none" };
  if (kind === "filter") return { sort: "jira", group: "none" };
  return { sort: "updated", group: "status" };
}

export const isSameArrangement = (a: Arrangement | undefined, b: Arrangement | undefined) =>
  a?.sort === b?.sort && a?.group === b?.group;

/** Whether the list comes in this order already. */
const isGiven = (sort: Sort): sort is "opened" | "jira" => sort === "opened" || sort === "jira";

/** Issues with the same value keep their order. */
export function arrange(issues: Issue[], { sort, group }: Arrangement, rank: Rank): IssueGroup[] {
  const sorted = isGiven(sort) ? issues : sortBy(issues, (issue) => valueOf(issue, sort, rank));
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
export function placeOf(issue: Issue, { sort, group }: Arrangement, rank: Rank) {
  const { key } = groupOf(issue, group, rank);
  return sort === "priority" || sort === "due" ? `${key} ${valueOf(issue, sort, rank)}` : key;
}

function sortBy(issues: Issue[], value: (issue: Issue) => number | string) {
  return issues
    .map((issue) => ({ issue, value: value(issue) }))
    .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0))
    .map(({ issue }) => issue);
}

function valueOf(issue: Issue, sort: Exclude<Sort, "opened" | "jira">, rank: Rank) {
  switch (sort) {
    case "updated":
      return -Date.parse(issue.updated);
    case "priority":
      return issue.priority ? rank(issue.priority) : Infinity;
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
      const order = ["inProgress", "toDo", "done"].indexOf(category);
      return { key: `${category} ${name}`, title: name, category, order };
    }
    case "assignee":
      return assignee
        ? { key: assignee.id, title: assignee.name, person: assignee, order: issue.isMine ? 0 : 1 }
        : { key: "", title: "Unassigned", person: null, order: 2 };
    case "priority":
      if (priority) return { key: priority.name, title: priority.name, order: rank(priority) };
      return issue.isComplete
        ? { key: "", title: "No priority", order: Infinity }
        : { key: "unknown", title: "Priority not loaded yet", order: Infinity };
    case "none":
      return { key: "all", title: "", order: 0 };
  }
}
