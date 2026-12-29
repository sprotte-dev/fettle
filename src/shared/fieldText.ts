import type { Field, FieldType, FieldValue, TimeTracking } from "../backend";
import { fullDate, longDay } from "./dates";
import { toText } from "./plainText";

/** What is left of an estimate that someone has removed. */
export const NO_TIME = "0m";

/** What a field contains, in one line. */
export function valueText(value: FieldValue, type: Field["type"]): string {
  switch (value.kind) {
    case "text":
    case "url":
      return value.content;
    case "number":
      return String(value.content);
    case "date":
      return longDay(value.content);
    case "time":
      return fullDate(value.content);
    case "people":
      return value.content.map(({ name }) => name).join(", ");
    case "choices":
      return value.content.map(({ name }) => name).join(type === "cascade" ? " › " : ", ");
    case "timeTracking":
      return timeText(value.content);
    case "longText":
      return toText(value.content);
    case "unreadable":
      return "Only shown in Jira";
  }
}

function timeText({ estimate, remaining, spent }: TimeTracking) {
  const parts = [
    [estimate, "estimated"],
    [spent, "spent"],
    [remaining, "left"],
  ];
  return parts
    .filter(([time]) => time && time !== NO_TIME)
    .map((part) => part.join(" "))
    .join(", ");
}

/** Whether Fettle can change the field without damaging what is in it. */
export const isEditable = ({ type }: Field, value: FieldValue | undefined) =>
  type !== "other" && value?.kind !== "unreadable";

export const isPerson = (type: FieldType) => type === "person" || type === "people";
