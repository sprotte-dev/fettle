// Fields of a form that Fettle only knows by their type.
import { useState, type ComponentProps, type ReactNode } from "react";
import type { FieldType, FieldValue, FormField } from "../backend";
import { Editor, type People } from "../editor/Editor";
import { NO_TIME, valueText } from "./fieldText";
import { Picker } from "./Picker";
import type { Anchor } from "./Popover";
import { tip } from "./Tooltip";
import { changeEntries, ValueInput, type OptionSource } from "./ValueInput";
import { Problem } from "./Problem";
import "./FormFields.css";

interface PickerButtonProps extends Omit<ComponentProps<"button">, "onClick"> {
  isLocked: boolean;
  onOpen: (anchor: Element) => void;
}

/** Opens something next to it. */
export const PickerButton = ({ isLocked, onOpen, ...props }: PickerButtonProps) => (
  <button
    type="button"
    aria-haspopup="dialog"
    aria-disabled={isLocked}
    onClick={(event) => !isLocked && onOpen(event.currentTarget)}
    {...props}
  />
);

interface FieldButtonProps {
  name: string;
  /** What is chosen. */
  value: string | undefined;
  isRequired: boolean;
  isLocked: boolean;
  onOpen: (anchor: Element) => void;
  /** How the value looks. By default, just its text. */
  children?: ReactNode;
}

export function FieldButton({ name, value, isRequired, children, ...props }: FieldButtonProps) {
  const isMissing = isRequired && !value;
  return (
    <PickerButton
      {...props}
      className={value ? "set" : undefined}
      aria-label={describe(name, value, isMissing)}
      {...tip(value ? name : isMissing ? "Jira requires this" : `Choose ${name.toLowerCase()}`)}
    >
      {value ? (children ?? value) : name}
      {isMissing && <Star />}
    </PickerButton>
  );
}

export const describe = (name: string, value: string | undefined, isMissing: boolean) =>
  `${name}: ${value ?? "not set"}${isMissing ? ", required" : ""}`;

/** What a button shows for a value. An estimate of nothing has no text of its own. */
export const filledText = (value: FieldValue | undefined, type: FieldType) =>
  value && (valueText(value, type) || NO_TIME);

export const Star = () => <span className="required">*</span>;

interface OtherFieldProps {
  field: FormField;
  value: FieldValue | undefined;
  isLocked: boolean;
}

/** Nobody could tell from the value alone which field it belongs to. */
export function OtherFieldButton({
  field: { name, type, isRequired },
  value,
  ...props
}: OtherFieldProps & { onOpen: (anchor: Element) => void }) {
  const text = filledText(value, type);
  return (
    <FieldButton name={name} value={text} isRequired={isRequired} {...props}>
      <span className="muted">{name}</span> {text}
    </FieldButton>
  );
}

interface LongTextProps extends OtherFieldProps {
  problem: string | undefined;
  people: People | undefined;
  /** Whether the user has just asked for it. */
  takesFocus: boolean;
  onChange: (value: FieldValue | null) => void;
  onSend: () => void;
  onCancel: () => void;
}

export function LongText({ field, value, isLocked, problem, onChange, ...props }: LongTextProps) {
  const { name, isRequired } = field;
  return (
    <section className="long-text">
      <h3 className="muted">
        {name}
        {isRequired && !value && <Star />}
      </h3>
      <Editor
        {...props}
        label={name}
        placeholder={`Add ${name.toLowerCase()}`}
        value={value?.kind === "longText" ? value.content : null}
        onChange={(content) => onChange(content && { kind: "longText", content })}
        isReadOnly={isLocked}
      />
      <Problem text={problem} />
    </section>
  );
}

interface PickerProps {
  anchor: Anchor;
  valueOf: (field: FormField) => FieldValue | undefined;
  optionsOf: (field: FormField) => OptionSource;
  /** `update` gets the latest value, and `null` empties the field. */
  onChange: (
    field: FormField,
    update: (value: FieldValue | undefined) => FieldValue | null,
  ) => void;
  onClose: () => void;
}

export function OtherFieldPicker({
  field,
  anchor,
  onChange,
  onClose,
  ...props
}: PickerProps & { field: FormField }) {
  return (
    <ValueInput
      // Nothing is sent yet, so it can also be emptied.
      field={{ ...field, isRequired: false, value: props.valueOf(field) }}
      isNew
      label={field.name}
      anchor={anchor}
      options={props.optionsOf(field)}
      onSave={async (value) => onChange(field, () => value)}
      onToggle={async (change) =>
        onChange(field, (value) => changeEntries(field.type, value, change))
      }
      onClose={onClose}
    />
  );
}

interface MoreFieldsProps extends PickerProps {
  fields: FormField[];
  /** Long texts need more space than a picker has. */
  onLongText: (field: FormField) => void;
}

/** Asks for the field first. */
export function MoreFieldsPicker({ fields, onLongText, ...props }: MoreFieldsProps) {
  const [field, setField] = useState<FormField>();
  if (field) return <OtherFieldPicker {...props} field={field} />;
  return (
    <Picker
      label="More fields"
      placeholder="Which field?"
      anchor={props.anchor}
      choices={fields.map((field) => ({ id: field.id, label: field.name, value: field }))}
      empty="There are no other fields"
      onChoose={(field) => (field.type === "longText" ? onLongText(field) : setField(field))}
      onClose={props.onClose}
    />
  );
}
