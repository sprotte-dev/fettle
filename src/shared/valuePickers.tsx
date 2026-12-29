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
} from "../backend";
import type { People } from "../editor/Editor";
import { useActions, type OtherField } from "./actions";
import { isEditable, isPerson, valueText } from "./fieldText";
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
  const actions = useActions();
  const [field, setField] = useState<OtherField>();
  const loaded = useChoices(async () => {
    const isOpen = actions.parts.panel?.issue?.id === issue.id;
    const fields = await editableFields(issue.id);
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

/** Throws texts like the backend does, because the picker shows them as they are. */
async function editableFields(id: string): Promise<OtherField[]> {
  let content = (await readIssue(id))?.content;
  if (!content?.form || !content.fields) {
    await loadIssue(id);
    content = (await readIssue(id))?.content;
  }
  if (!content?.form || !content.fields) throw "The fields of this issue are not loaded yet.";
  const values = new Map(content.fields.map(({ id, value }) => [id, value]));
  return content.form.fields
    .map((field) => ({ ...field, value: values.get(field.id) }))
    .filter((field) => isEditable(field, field.value));
}

/** Everyone who can be mentioned or entered in an issue. */
export const peopleOf = (issueId: string): People => ({
  scope: issueId,
  saved: () => assignablePeople(issueId),
  find: (query) => findPeople(issueId, query),
});

export function optionsOf(issueId: string, field: Field): OptionSource {
  if (isPerson(field.type)) {
    const { saved, find } = peopleOf(issueId);
    return { known: saved, find };
  }
  return {
    known: () => fieldOptions(issueId, field.id),
    find: (query) => findFieldOptions(issueId, field, query),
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
      options={optionsOf(issue.id, field)}
      onSave={(value) => saveEdit(account, issue.id, toEdit(value), toEdit(before))}
      onToggle={(change) =>
        saveEdit(account, issue.id, { field: "entries", value: { id, name, type, ...change } })
      }
      onClose={onClose}
    />
  );
}
