// Puts into words what Jira writes into the history of an issue.
import type { HistoryValue } from "../backend";
import { fullDate, longDay } from "../shared/dates";
import { NO_TIME } from "../shared/fieldText";

/** The history has names of its own for these fields. */
const NAMES: Record<string, string> = {
  duedate: "Due date",
  issuetype: "Type",
  timespent: "Time spent",
  timeestimate: "Remaining estimate",
  timeoriginalestimate: "Original estimate",
  IssueParentAssociation: "Parent",
  RemoteWorkItemLink: "Web link",
  Version: "Affects version",
  softArchived: "Archived",
};

const DURATIONS = ["timespent", "timeestimate", "timeoriginalestimate"];

/** The fields whose values have the ID of a person. */
export const PEOPLE = ["assignee", "reporter"];

/** How Jira writes a choice with a second one below it. */
const CASCADE = /^Parent values: (.*?)\(\d+\)(?:Level 1 values: (.*)\(\d+\))?$/;

export const historyName = (field: string) =>
  NAMES[field] ?? field.charAt(0).toUpperCase() + field.slice(1);

/** Days, times, durations and some choices are not meant for people in there. */
export function historyText(field: string, { id, text }: HistoryValue) {
  if (DURATIONS.includes(field) && /^\d+$/.test(text)) return duration(Number(text));
  const [, parent, child] = CASCADE.exec(text) ?? [];
  if (parent) return child ? `${parent} › ${child}` : parent;
  if (id && /^\d{4}-\d\d-\d\d$/.test(id)) return longDay(id);
  // WebKit needs the colon that Jira leaves out in "+0100".
  const time = id?.replace(/([+-]\d\d)(\d\d)$/, "$1:$2");
  return time && /^\d{4}-\d\d-\d\dT/.test(time) ? fullDate(time) : text;
}

function duration(seconds: number) {
  const minutes = Math.round(seconds / 60);
  const parts = [
    [Math.floor(minutes / 60), "h"],
    [minutes % 60, "m"],
  ] as const;
  const shown = parts.filter(([count]) => count > 0).map((part) => part.join(""));
  return shown.join(" ") || NO_TIME;
}
