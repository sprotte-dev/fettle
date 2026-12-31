// The fields that an issue shows below its title when the others have no space next to its texts. The
// user chooses them, apart from those of the lists: a list loads every field for all of its issues.
import type { Field, FieldType } from "../backend";
import { isTexts, parseSaved } from "./parseSaved";
import { useStored } from "./saved";

const own = (id: string, name: string, type: FieldType): Field => ({ id, name, type });

/** Jira's form says whether the user may change it, like for the fields that a team has added. */
export const REPORTER = own("reporter", "Reporter", "person");

/** Those that every issue has. Jira's own list of fields lacks some of them. */
export const OWN_FIELDS = [
  own("status", "Status", "choice"),
  own("priority", "Priority", "choice"),
  own("assignee", "Assignee", "person"),
  own("duedate", "Due date", "date"),
  own("labels", "Labels", "labels"),
  own("issuetype", "Type", "choice"),
  own("project", "Project", "project"),
  REPORTER,
  own("timetracking", "Time tracking", "timeTracking"),
  own("created", "Created", "dateTime"),
  own("updated", "Updated", "dateTime"),
];

const STANDARD = ["status", "priority", "assignee", "duedate"];
/** Has its place in front of the key of the issue. */
export const PARENT = "parent";

/** Their IDs, in the order in which the user has chosen them. */
export function useMainFields() {
  const [stored, store] = useStored("mainFields");
  const chosen = parseSaved<string[]>(stored, isTexts);
  const ids = chosen ?? STANDARD;
  return {
    ids,
    isStandard: chosen === undefined,
    toggle: (id: string) =>
      store(JSON.stringify(ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id])),
    reset: () => store(""),
  };
}
