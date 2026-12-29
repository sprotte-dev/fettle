// The values that the user has filled in for the fields of a form.
import type { Field, FieldValue, FilledField, FormField } from "../backend";
import { trim } from "../editor/document";

export const REQUIRED = "Jira requires this.";

export const valueOf = (fields: FilledField[], id: string) =>
  fields.find((field) => field.id === id)?.value;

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
