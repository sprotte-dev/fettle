import type { Issue, StatusCategory } from "../backend";
import type { Rank } from "../lists/arrange";
import { finder } from "./text";

export type FilterField = "status" | "assignee" | "priority" | "type" | "label";

export const FILTER_FIELDS: FilterField[] = ["status", "assignee", "priority", "type", "label"];

/**
 * The text has to be in the key or summary. For each field, one of the chosen values is enough.
 * Nothing chosen means everything.
 */
export type Filter = { text: string } & Record<FilterField, string[]>;

export const NO_FILTER: Filter = {
  text: "",
  status: [],
  assignee: [],
  priority: [],
  type: [],
  label: [],
};

/** The value of issues without a person, a priority or a label. */
export const NONE = "";

export interface FilterOption {
  value: string;
  name: string;
  /** Only for the status. */
  category?: StatusCategory;
}

export const isFiltering = (filter: Filter) =>
  filter.text.trim() !== "" || FILTER_FIELDS.some((field) => filter[field].length > 0);

export const isSameFilter = (a: Filter, b: Filter) =>
  a.text.trim() === b.text.trim() &&
  FILTER_FIELDS.every(
    (field) =>
      a[field].length === b[field].length && a[field].every((value) => b[field].includes(value)),
  );

/** Names a value in `Memory.names`. */
export const nameKey = (field: FilterField, value: string) => `${field} ${value}`;

/** Keeps the order. */
export function filterIssues(issues: Issue[], filter: Filter) {
  if (!isFiltering(filter)) return issues;
  const isFound = finder(filter.text);
  const fields = FILTER_FIELDS.filter((field) => filter[field].length > 0);
  return issues.filter(
    (issue) =>
      isFound(`${issue.key} ${issue.summary}`) &&
      fields.every((field) =>
        optionsOf(issue, field).some(({ value }) => filter[field].includes(value)),
      ),
  );
}

/** What can be chosen for a field so that at least one of the issues matches. */
export function filterOptions(issues: Issue[], field: FilterField, rank?: Rank): FilterOption[] {
  const options = new Map<string, FilterOption & { order: number }>();
  for (const issue of issues) {
    for (const option of optionsOf(issue, field)) {
      if (!options.has(option.value)) {
        options.set(option.value, { ...option, order: orderOf(issue, field, option, rank) });
      }
    }
  }
  return [...options.values()]
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .map(({ order: _, ...option }) => option);
}

/**
 * Empty when Fettle does not know the value yet, which is not the same as having none.
 *
 * Statuses, priorities and types count as the same when their names are, because every
 * team-managed project has its own IDs for them.
 */
function optionsOf(issue: Issue, field: FilterField): FilterOption[] {
  const named = (value: { name: string } | null, none: string) => {
    if (value) return [{ value: value.name, name: value.name }];
    return issue.isComplete ? [{ value: NONE, name: none }] : [];
  };
  switch (field) {
    case "status":
      return [
        { value: issue.status.name, name: issue.status.name, category: issue.status.category },
      ];
    case "assignee":
      return [
        issue.assignee
          ? { value: issue.assignee.id, name: issue.assignee.name }
          : { value: NONE, name: "Unassigned" },
      ];
    case "priority":
      return named(issue.priority, "No priority");
    case "type":
      return named(issue.kind, "No type");
    case "label":
      return issue.labels.length > 0
        ? issue.labels.map((label) => ({ value: label, name: label }))
        : named(null, "No label");
  }
}

const CATEGORY_ORDER: StatusCategory[] = ["toDo", "inProgress", "done"];

/** Statuses follow the work, priorities start with the highest, everything else goes by name. */
function orderOf(issue: Issue, field: FilterField, { value }: FilterOption, rank?: Rank) {
  if (value === NONE) return -1;
  if (field === "status") return CATEGORY_ORDER.indexOf(issue.status.category);
  if (field === "priority" && issue.priority) {
    return rank?.(issue.priority) ?? Number(issue.priority.id);
  }
  return 0;
}
