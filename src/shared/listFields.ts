// The fields that the user has chosen for lists and boards: what they contain, and how that is
// shown, filtered and grouped.
import { createContext, use } from "react";
import type { FieldValue, Issue, ListField, Person } from "../backend";
import { shortDate, shortDay } from "./dates";
import { isPerson, valueText } from "./fieldText";

/** The chosen ones, by name. */
export const ListFieldsContext = createContext<ListField[]>([]);

export const useListFields = () => use(ListFieldsContext);

/** One of the values of a field, or what stands for all of them when single ones say little. */
export interface Entry {
  key: string;
  name: string;
  person?: Person;
}

/** `null` when it is empty, `undefined` while Fettle does not know. */
export function valueIn(issue: Issue, id: string): FieldValue | null | undefined {
  const { reporter, parent, due } = issue;
  const own = (value: FieldValue | null) => (value || issue.isComplete ? value : undefined);
  switch (id) {
    case "reporter":
      return own(reporter && { kind: "people", content: [reporter] });
    case "parent":
      return own(
        parent && {
          kind: "choices",
          content: [{ id: parent.id, name: `${parent.key} ${parent.summary}` }],
        },
      );
    case "duedate":
      return own(due === null ? null : { kind: "date", content: due });
    default:
      return issue.others[id];
  }
}

/** Empty when the field is, `undefined` while Fettle does not know. */
export function entriesIn(issue: Issue, field: ListField): Entry[] | undefined {
  const value = valueIn(issue, field.id);
  if (!value) return value === null ? [] : undefined;
  switch (value.kind) {
    case "people":
      return value.content.map((person) => ({ key: person.id, name: person.name, person }));
    case "choices": {
      if (field.type === "cascade") {
        const name = valueText(value, field.type);
        return [{ key: name, name }];
      }
      // Every team-managed project has its own IDs for options with the same name.
      const byId = field.id === "parent";
      return value.content.map(({ id, name }) => ({ key: byId ? id : name, name }));
    }
    case "number":
    case "text": {
      const name = String(value.content);
      return [{ key: name, name }];
    }
    default:
      return [{ key: "set", name: `With ${field.name}` }];
  }
}

/** Stands for the value of an empty field. */
export const nothingIn = ({ name, type }: ListField) => ({
  name: `No ${name}`,
  person: isPerson(type) ? null : undefined,
});

/** Whether issues with the same value belong together. */
export const isGroupable = ({ type }: ListField) => !["date", "dateTime", "url"].includes(type);

/** What comes first has the smallest value: high numbers and early days. Empty fields are last. */
export function orderIn(issue: Issue, { id, type }: ListField): number | string {
  const value = valueIn(issue, id);
  if (!value) return ["number", "date", "dateTime"].includes(type) ? Infinity : "\uffff";
  switch (value.kind) {
    case "number":
      return -value.content;
    case "date":
    case "time":
      return Date.parse(value.content);
    default:
      return sortable(valueText(value, type));
  }
}

/** Umlauts are next to their letter, and TEA-9 comes before TEA-10. */
const sortable = (text: string) =>
  text
    .normalize("NFD")
    .toLowerCase()
    .replace(/\d+/g, (digits) => digits.padStart(10, "0"));

/** Short enough for a row or card. Without its name, a number would say nothing. */
export function shortText(value: FieldValue, { name, type }: ListField) {
  switch (value.kind) {
    case "number":
      return `${name} ${value.content}`;
    case "date":
      return shortDay(value.content);
    case "time":
      return shortDate(value.content);
    default:
      return valueText(value, type);
  }
}
