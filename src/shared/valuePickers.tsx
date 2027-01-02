// Changes the fields of an issue that Fettle only knows by their type.
import { useState } from "react";
import {
  assignablePeople,
  fieldOptions,
  findFieldOptions,
  findPeople,
  loadIssue,
  readIssue,
  type Edit,
  type Field,
  type FieldValue,
  type ListField,
} from "../backend";
import type { People } from "../editor/Editor";
import { useActions, type OtherField } from "./actions";
import { isEditable, isPerson, valueText } from "./fieldText";
import { valueIn } from "./listFields";
import { Picker } from "./Picker";
import { useChoices, type PickerProps } from "./pickers";
import { saveEdit, useAccount } from "./saved";
import { ValueInput, type OptionSource } from "./ValueInput";

interface Props extends PickerProps {
  field: OtherField;
}

/** Asks for one of the fields that have no key of their own, and then for its value. */
export function AnyFieldPicker(props: PickerProps) {
  const { issue, anchor, onClose } = props;
  const account = useAccount();
  const actions = useActions();
  const [field, setField] = useState<OtherField>();
  const loaded = useChoices(async () => {
    const isOpen = actions.parts.panel?.issue?.id === issue.id;
    const fields = await editableFields(account, issue.id);
    return fields
      .filter(({ type }) => type !== "longText" || isOpen)
      .map((field) => ({
        id: field.id,
        label: field.name,
        hint: field.value && valueText(field.value, field.type),
        value: field,
      }));
  });

  if (field) return <ValuePicker {...props} field={field} />;
  return (
    <Picker
      label={`Change a field of ${issue.key}`}
      placeholder="Which field?"
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error}
      empty="There are no other fields to change"
      onChoose={(field) => {
        if (field.type !== "longText") return setField(field);
        onClose();
        actions.shell.pick(field, issue);
      }}
      onClose={onClose}
    />
  );
}

/** Changes a field that was clicked in a list, which does not know what Jira allows. */
export function ListValuePicker({ field, ...props }: PickerProps & { field: ListField }) {
  const account = useAccount();
  const { issue, anchor, onClose } = props;
  const [found, setFound] = useState<OtherField>();
  const { error } = useChoices(async () => {
    const fields = await editableFields(account, issue.id);
    const found = fields.find(({ id }) => id === field.id);
    if (!found) throw `Jira does not let you change ${field.name} of ${issue.key} here.`;
    // The page of the issue can be older than its row, and the row older than what has just loaded.
    const latest = (await readIssue(account, issue.id)) ?? issue;
    setFound({ ...found, value: valueIn(latest, field.id) ?? undefined });
    return [];
  });
  if (found) return <ValuePicker {...props} field={found} />;
  return (
    <Picker
      label={`Change ${field.name} of ${issue.key}`}
      anchor={anchor}
      choices={undefined}
      error={error}
      empty=""
      onChoose={() => {}}
      onClose={onClose}
    />
  );
}

/** Throws texts like the backend does, because the picker shows them as they are. */
async function editableFields(account: string, id: string): Promise<OtherField[]> {
  let issue = await readIssue(account, id);
  if (!issue?.content?.form || !issue.content.fields) {
    await loadIssue(account, id);
    issue = await readIssue(account, id);
  }
  if (!issue?.content?.form || !issue.content.fields) {
    throw "The fields of this issue are not loaded yet.";
  }
  const { form, fields } = issue.content;
  const values = new Map(fields.map(({ id, value }) => [id, value]));
  const reporter = valueIn(issue, "reporter");
  if (reporter) values.set("reporter", reporter);
  return form.fields
    .map((field) => ({ ...field, value: values.get(field.id) }))
    .filter((field) => isEditable(field, field.value));
}

/** Everyone who can be mentioned or entered in an issue. */
export const peopleOf = (account: string, issueId: string): People => ({
  scope: issueId,
  saved: () => assignablePeople(account, issueId),
  find: (query) => findPeople(account, issueId, query),
});

export function optionsOf(account: string, issueId: string, field: Field): OptionSource {
  if (isPerson(field.type)) {
    const { saved, find } = peopleOf(account, issueId);
    const known = async () => {
      const [people, inJira] = await Promise.all([
        saved(),
        fieldOptions(account, issueId, field.id),
      ]);
      const others = inJira?.filter(({ id }) => !people.some((person) => person.id === id));
      return [...people, ...(others ?? [])];
    };
    return { known, find };
  }
  return {
    known: () => fieldOptions(account, issueId, field.id),
    find: (query) => findFieldOptions(account, issueId, field, query),
  };
}

export function ValuePicker({ issue, field, anchor, onClose }: Props) {
  const account = useAccount();
  const { id, name, type, value: before = null } = field;
  const toEdit = (value: FieldValue | null): Edit => ({
    field: "field",
    value: { id, name, type, value },
  });
  return (
    <ValueInput
      field={field}
      label={`Change ${name} of ${issue.key}`}
      anchor={anchor}
      options={optionsOf(account, issue.id, field)}
      onSave={(value) => saveEdit(account, issue.id, toEdit(value), toEdit(before))}
      onToggle={(change) =>
        saveEdit(account, issue.id, { field: "entries", value: { id, name, type, ...change } })
      }
      onClose={onClose}
    />
  );
}
