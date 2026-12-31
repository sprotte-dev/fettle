// The values that the user has filled in for the fields of a form.
import type {
  Choice,
  Edit,
  Field,
  FieldValue,
  FilledField,
  FormField,
  IssueDetails,
} from "../backend";
import { trim } from "../editor/document";
import { isPerson } from "./fieldText";
import { valueIn } from "./listFields";

export const REQUIRED = "Jira requires this.";

export const valueOf = (fields: FilledField[], id: string) =>
  fields.find((field) => field.id === id)?.value;

/** What an issue has in a field that a form can ask for. */
export function savedValue(issue: IssueDetails, id: string): FieldValue | null {
  const { assignee, priority, labels, description, content } = issue;
  switch (id) {
    case "assignee":
      return assignee && { kind: "people", content: [assignee] };
    case "priority":
      return priority && { kind: "choices", content: [priority] };
    case "labels":
      return labels.length > 0
        ? { kind: "choices", content: labels.map((label) => ({ id: label, name: label })) }
        : null;
    case "description":
      return description && { kind: "longText", content: description };
    default:
      return valueOf(content?.fields ?? [], id) ?? valueIn(issue, id) ?? null;
  }
}

/** The IDs of the fields that an edit changes, as forms call them. */
export function changedIn(edit: Edit): string[] {
  switch (edit.field) {
    case "status":
      return (edit.value.fields ?? []).map(({ id }) => id);
    case "field":
    case "entries":
      return [edit.value.id];
    case "due":
      return ["duedate"];
    default:
      return [edit.field];
  }
}

/**
 * What the user knows about a field that they have just changed. It only comes from the edit, because
 * the issue can have entries of others by now that they have not seen.
 */
export function valueAfter(
  edit: Edit,
  known: FilledField[],
  { id, type }: Field,
  issue: IssueDetails,
): FieldValue | null {
  if (edit.field === "status") return valueOf(edit.value.fields ?? [], id) ?? null;
  if (edit.field === "field") return edit.value.value;
  if (edit.field !== "entries" && edit.field !== "labels") {
    return savedValue({ ...issue, [edit.field]: edit.value }, id);
  }
  const toChoice = (entry: string | Choice) =>
    typeof entry === "string" ? { id: entry, name: entry } : entry;
  const [added, removed] = [edit.value.added, edit.value.removed].map((all) => all.map(toChoice));
  const before = valueOf(known, id);
  const entries = before?.kind === "people" || before?.kind === "choices" ? before.content : [];
  const isChanged = (entry: Choice) => [...added, ...removed].some(({ id }) => id === entry.id);
  const content = [...entries.filter((entry) => !isChanged(entry)), ...added];
  return content.length > 0 ? { kind: isPerson(type) ? "people" : "choices", content } : null;
}

/** `null` empties the field. */
export function withValue(
  fields: FilledField[],
  { id, name, type }: Field,
  value: FieldValue | null,
) {
  const others = fields.filter((field) => field.id !== id);
  return value ? [...others, { id, name, type, value }] : others;
}

/** What Jira gets: only what is in the form, and nothing for a long text without words. */
export const toSend = (fields: FilledField[], form: FormField[]) =>
  fields.flatMap((field): FilledField[] => {
    if (!form.some(({ id }) => id === field.id)) return [];
    if (field.value.kind !== "longText") return [field];
    const content = trim(field.value.content);
    return content ? [{ ...field, value: { kind: "longText", content } }] : [];
  });

/** The required fields without a value, by ID, with what to tell the user. */
export const missingIn = (fields: FilledField[], form: FormField[]) =>
  Object.fromEntries(
    form
      .filter(({ id, isRequired }) => isRequired && !valueOf(fields, id))
      .map(({ id }) => [id, REQUIRED]),
  );
