import type { Issue, ListField, Person, StatusCategory } from "../backend";
import type { Rank } from "../lists/arrange";
import { entriesIn, nothingIn } from "./listFields";
import { finder } from "./text";

export type FilterField = "status" | "assignee" | "priority" | "type" | "label";

export const FILTER_FIELDS: FilterField[] = ["status", "assignee", "priority", "type", "label"];

/**
 * The text has to be in the key or summary. For each field, one of the chosen values is enough.
 * Nothing chosen means everything.
 */
export type Filter = { text: string } & Record<FilterField, string[]> & {
    /** The same for the fields that the user has chosen for lists, by ID. */
    others: Record<string, string[]>;
  };

export const NO_FILTER: Filter = {
  text: "",
  status: [],
  assignee: [],
  priority: [],
  type: [],
  label: [],
  others: {},
};

/** What a filter can look at. */
export type Filterable = FilterField | ListField;

export const idOf = (field: Filterable) => (typeof field === "string" ? field : field.id);

export const chosenIn = (filter: Filter, field: Filterable) =>
  typeof field === "string" ? filter[field] : (filter.others[field.id] ?? []);

export function withChosen(filter: Filter, field: Filterable, values: string[]): Filter {
  if (typeof field === "string") return { ...filter, [field]: values };
  const { [field.id]: _, ...others } = filter.others;
  if (values.length > 0) others[field.id] = values;
  return { ...filter, others };
}

/** The fields by which it filters although the user has removed them from lists. */
export const goneFrom = (filter: Filter, fields: ListField[]) =>
  Object.keys(filter.others).filter((id) => !fields.some((field) => field.id === id));

/** The value of issues without a person, a priority or a label. */
export const NONE = "";

export interface FilterOption {
  value: string;
  name: string;
  /** Only for the status. */
  category?: StatusCategory;
  /** Only for people. `null` stands for nobody. */
  person?: Person | null;
}

export const isFiltering = (filter: Filter) =>
  filter.text.trim() !== "" ||
  FILTER_FIELDS.some((field) => filter[field].length > 0) ||
  Object.keys(filter.others).length > 0;

export function isSameFilter(a: Filter, b: Filter) {
  const isSame = (a: string[] = [], b: string[] = []) =>
    a.length === b.length && a.every((value) => b.includes(value));
  const others = Object.keys({ ...a.others, ...b.others });
  return (
    a.text.trim() === b.text.trim() &&
    FILTER_FIELDS.every((field) => isSame(a[field], b[field])) &&
    others.every((id) => isSame(a.others[id], b.others[id]))
  );
}

/** Names a value in `Memory.names`. */
export const nameKey = (fieldId: string, value: string) => `${fieldId} ${value}`;

/** Names a field there, for when it is not in lists any more. */
export const fieldNameKey = (fieldId: string) => nameKey("field", fieldId);

/**
 * Keeps the order. `chosen` are the fields that the user has chosen for lists. Nothing matches a
 * filter by any other field, because Fettle does not know what is in there.
 */
export function filterIssues(issues: Issue[], filter: Filter, chosen: ListField[] = []) {
  if (!isFiltering(filter)) return issues;
  if (goneFrom(filter, chosen).length > 0) return [];
  const isFound = finder(filter.text);
  const fields = [...FILTER_FIELDS, ...chosen]
    .map((field) => ({ field, values: chosenIn(filter, field) }))
    .filter(({ values }) => values.length > 0);
  return issues.filter(
    (issue) =>
      isFound(`${issue.key} ${issue.summary}`) &&
      fields.every(({ field, values }) =>
        optionsOf(issue, field).some(({ value }) => values.includes(value)),
      ),
  );
}

/** What can be chosen for a field so that at least one of the issues matches. */
export function filterOptions(issues: Issue[], field: Filterable, rank?: Rank): FilterOption[] {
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
function optionsOf(issue: Issue, field: Filterable): FilterOption[] {
  const named = (value: { name: string } | null, none: string) => {
    if (value) return [{ value: value.name, name: value.name }];
    return issue.isComplete ? [{ value: NONE, name: none }] : [];
  };
  if (typeof field === "object") {
    const entries = entriesIn(issue, field);
    return entries?.length === 0
      ? [{ value: NONE, ...nothingIn(field) }]
      : (entries ?? []).map(({ key, name, person }) => ({ value: key, name, person }));
  }
  switch (field) {
    case "status":
      return [
        { value: issue.status.name, name: issue.status.name, category: issue.status.category },
      ];
    case "assignee":
      return [
        {
          value: issue.assignee?.id ?? NONE,
          name: issue.assignee?.name ?? "Unassigned",
          person: issue.assignee,
        },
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

/** Statuses are in the same order as the groups of a list. What has no order goes by name. */
function orderOf(issue: Issue, field: Filterable, { value }: FilterOption, rank?: Rank) {
  if (value === NONE) return -Infinity;
  if (typeof field === "object") return field.type === "number" ? Number(value) : 0;
  if (field === "status") return rank?.status(issue.status) ?? 0;
  if (field === "priority" && issue.priority) {
    return rank?.priority(issue.priority) ?? Number(issue.priority.id);
  }
  return 0;
}
