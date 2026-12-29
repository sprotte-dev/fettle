// What the user can enter into a field that Fettle only knows by its type.
import { useEffect, useEffectEvent, useState } from "react";
import {
  assignablePeople,
  fieldOptions,
  findFieldOptions,
  findPeople,
  loadIssue,
  readIssue,
  type Choice as Entry,
  type Edit,
  type FieldOption,
  type FieldType,
  type FieldValue,
  type TimeTracking,
} from "../backend";
import { useActions, type OtherField } from "./actions";
import { Avatar } from "./Avatar";
import { toDay, toTime } from "./dates";
import { DayPicker } from "./DayPicker";
import { isEditable, NO_TIME, valueText } from "./fieldText";
import { findChoices, Picker, type Choice } from "./Picker";
import { useChoices, useChoosing, useToggling, withNewLabel, type PickerProps } from "./pickers";
import { saveEdit, useAccount } from "./saved";
import { typedUrl } from "./urls";
import { useJira } from "./useJira";
import { ValueForm } from "./ValueForm";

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

export function ValuePicker(props: Props) {
  switch (props.field.type) {
    case "text":
    case "url":
    case "number":
      return <TextForm {...props} />;
    case "timeTracking":
      return <TimeForm {...props} />;
    case "date":
      return <DateForm {...props} />;
    case "dateTime":
      return <DateTimeForm {...props} />;
    case "people":
    case "choices":
    case "labels":
    case "groups":
    case "versions":
    case "components":
      return <EntriesPicker {...props} />;
    case "person":
    case "choice":
    case "cascade":
    case "group":
    case "version":
    case "project":
    case "sprint":
    case "team":
      return <EntryPicker {...props} />;
    // The page of the issue has an editor for long texts, and Jira one for everything else.
    case "longText":
    case "other":
      return null;
  }
}

/** Saves the only value of a field. `null` empties it. */
function useSaving({ field, issue, onClose }: Props) {
  const account = useAccount();
  const choosing = useChoosing(onClose);
  const { id, name, type, isRequired, value: before } = field;
  const toEdit = (value: FieldValue | null): Edit => ({
    field: "field",
    value: { id, name, type, value },
  });
  const save = (value: FieldValue | null) =>
    choosing.run(async () => {
      if (value === null && isRequired) throw mustNotBeEmpty(name);
      await saveEdit(account, issue.id, toEdit(value), toEdit(before ?? null));
    });
  return { ...choosing, save };
}

const mustNotBeEmpty = (name: string) => `Jira requires a value for ${name}.`;
const labelOf = ({ field, issue }: Props) => `Change ${field.name} of ${issue.key}`;

function TextForm(props: Props) {
  const { field, anchor, onClose } = props;
  const { save, error, setError, clearError } = useSaving(props);

  const before = field.value ? valueText(field.value, field.type) : "";

  function read(text: string) {
    if (text === before.trim()) return onClose();
    if (!text) return save(null);
    if (field.type === "text") return save({ kind: "text", content: text });
    if (field.type === "number") {
      // Many keyboards have a comma where the decimal point is.
      if (!/^-?\d+([.,]\d+)?$/.test(text)) return setError("This is not a number.");
      return save({ kind: "number", content: Number(text.replace(",", ".")) });
    }
    const url = typedUrl(text);
    return url ? save({ kind: "url", content: url }) : setError("This is not a link.");
  }

  return (
    <ValueForm
      label={labelOf(props)}
      anchor={anchor}
      inputs={[
        {
          // Next to the value, the name of the field is in sight.
          name: anchor ? undefined : field.name,
          value: before,
          placeholder: anchor && field.name,
          isMultiline: field.type === "text",
        },
      ]}
      error={error}
      onChange={clearError}
      onSave={([text]) => read(text)}
      onClose={onClose}
    />
  );
}

const NO_TIMES: TimeTracking = { estimate: null, remaining: null, spent: null };

function TimeForm(props: Props) {
  const { field, anchor, onClose } = props;
  const { save, error, setError, clearError } = useSaving(props);
  const times = field.value?.kind === "timeTracking" ? field.value.content : NO_TIMES;

  const before = [times.estimate ?? "", times.remaining ?? ""];

  function read(texts: string[]) {
    if (texts.every((text, index) => text === before[index])) return onClose();

    const isTime = (text: string) => /^(\d+([.,]\d+)?\s*[wdhm]\s*)*$/i.test(text);
    if (!texts.every(isTime)) return setError('Write times like "2d 4h".');
    // Jira would keep an estimate that is just missing.
    const [estimate, remaining] = [times.estimate, times.remaining].map(
      (before, index) => texts[index] || (before && NO_TIME),
    );
    const isEmpty = texts.every((text) => !text) && !times.spent;
    save(isEmpty ? null : { kind: "timeTracking", content: { ...times, estimate, remaining } });
  }

  return (
    <ValueForm
      label={labelOf(props)}
      anchor={anchor}
      inputs={[
        { name: "Estimated", value: before[0], placeholder: "2d 4h" },
        { name: "Left", value: before[1], placeholder: "4h" },
      ]}
      error={error}
      onChange={clearError}
      onSave={read}
      onClose={onClose}
    />
  );
}

function DateForm(props: Props) {
  const { field, anchor, onClose } = props;
  const { save, error } = useSaving(props);
  return (
    <DayPicker
      label={labelOf(props)}
      name={field.name}
      value={field.value?.kind === "date" ? field.value.content : null}
      isRequired={field.isRequired}
      anchor={anchor}
      error={error}
      onChoose={(day) => save(day === null ? null : { kind: "date", content: day })}
      onClose={onClose}
    />
  );
}

function DateTimeForm(props: Props) {
  const { field, anchor, onClose } = props;
  const { save, error } = useSaving(props);
  const before = field.value?.kind === "time" ? new Date(field.value.content) : undefined;
  const [time, setTime] = useState(before ? toTime(before) : "09:00");
  return (
    <DayPicker
      label={labelOf(props)}
      name={field.name}
      value={before ? toDay(before) : null}
      time={{ value: time, onChange: setTime }}
      isRequired={field.isRequired}
      anchor={anchor}
      error={error}
      onChoose={(day) => {
        if (day === null) return save(null);
        // The user can have emptied a part of the time.
        const chosen = new Date(`${day}T${time || "00:00"}`);
        save({ kind: "time", content: chosen.toISOString() });
      }}
      onClose={onClose}
    />
  );
}

const isPerson = (type: FieldType) => type === "person" || type === "people";

const toValue = (type: FieldType, content: Entry[]): FieldValue => ({
  kind: isPerson(type) ? "people" : "choices",
  content,
});

const entriesOf = ({ value }: OtherField): Entry[] =>
  value?.kind === "people" || value?.kind === "choices" ? value.content : [];

function EntryPicker(props: Props) {
  const { field, anchor, onClose } = props;
  const { save, error, isBusy, clearError } = useSaving(props);
  const options = useOptions(props);
  const current = idOf(entriesOf(field));
  const others = options.choices?.filter(({ id }) => id !== current);
  const none: Choice<Entry[]> = { id: "", label: "None", value: [] };
  return (
    <Picker
      label={labelOf(props)}
      anchor={anchor}
      choices={others && current && !field.isRequired ? [none, ...others] : others}
      find={(query) => others && options.find(others, query)}
      onQuery={(query) => {
        clearError();
        options.search(query);
      }}
      error={options.error ?? error}
      note={options.note}
      empty="There is nothing else to choose"
      isBusy={isBusy}
      onChoose={(entries) => save(entries.length === 0 ? null : toValue(field.type, entries))}
      onClose={onClose}
    />
  );
}

/** Stays open, and every choice counts at once. */
function EntriesPicker(props: Props) {
  const { field, issue, anchor, onClose } = props;
  const { id, name, type, isRequired } = field;
  const account = useAccount();
  const [first] = useState(() => entriesOf(field));
  const { chosen, toggle, error, setError } = useToggling(
    first,
    (entry) => entry.id,
    (change) =>
      saveEdit(account, issue.id, { field: "entries", value: { id, name, type, ...change } }),
  );
  const options = useOptions(props);
  const isIn = (entries: Entry[], { id }: Entry) => entries.some((entry) => entry.id === id);

  const known = options.choices ?? [];
  const missing = [...first, ...chosen].filter(
    (entry, index, all) =>
      !known.some(({ id }) => id === entry.id) &&
      all.findIndex(({ id }) => id === entry.id) === index,
  );
  const choices =
    options.choices &&
    [...missing.map((entry) => toChoice(type, [entry])), ...known].map((choice) => ({
      ...choice,
      isChosen: isIn(chosen, choice.value[0]),
    }));

  function find(query: string) {
    if (!choices) return;
    const found = options.find(choices, query);
    if (type !== "labels") return found;
    return withNewLabel(found, choices, query, (label) => [{ id: label, name: label }]);
  }

  function choose(entry: Entry) {
    const isLast = chosen.length === 1 && isIn(chosen, entry);
    if (isRequired && isLast) setError(mustNotBeEmpty(name));
    else toggle(entry);
  }

  return (
    <Picker
      label={labelOf(props)}
      anchor={anchor}
      choices={choices}
      find={find}
      onQuery={(query) => {
        setError(undefined);
        options.search(query);
      }}
      error={options.error ?? error}
      note={options.note}
      empty={type === "labels" ? "Type to add the first one" : "There is nothing to choose"}
      onChoose={([entry]) => choose(entry)}
      onClose={onClose}
    />
  );
}

const idOf = (entries: Entry[]) => entries.map(({ id }) => id).join(" ");

function toChoice(type: FieldType, entries: Entry[]): Choice<Entry[]> {
  const [entry] = entries;
  return {
    id: idOf(entries),
    label: entries.map(({ name }) => name).join(" › "),
    icon: isPerson(type) ? <Avatar person={entry} /> : undefined,
    value: entries,
  };
}

/** The options of a cascade, with those below each of them right after it. */
const toChoices = (type: FieldType, options: FieldOption[]) =>
  options.flatMap(({ id, name, below = [] }) => {
    const option = { id, name };
    return [[option], ...below.map((other) => [option, other])].map((entries) =>
      toChoice(type, entries),
    );
  });

/** Fields with more options than Jira sends at once. */
const SEARCHED: FieldType[] = ["person", "people", "labels", "group", "groups", "team"];
/** Fields whose options change too often to rely on what Fettle remembers. */
const CHANGING: FieldType[] = ["labels", "group", "groups", "team", "sprint"];

/**
 * What the user can choose: at once what Fettle remembers, and then what Jira finds. Without a
 * connection, the first part still works.
 */
function useOptions({ field, issue }: Props) {
  const { type } = field;
  const [choices, setChoices] = useState<Choice<Entry[]>[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");

  /** Adds what Jira finds to the choices and returns the IDs of it. */
  async function ask(query: string) {
    const options = isPerson(type)
      ? await findPeople(issue.id, query)
      : await findFieldOptions(issue.id, field, query);
    const loaded = toChoices(type, options);
    setChoices((known = []) => {
      const ids = new Set(known.map(({ id }) => id));
      return [...known, ...loaded.filter(({ id }) => !ids.has(id))];
    });
    setError(undefined);
    return loaded.map(({ id }) => id);
  }
  const jira = useJira(SEARCHED.includes(type) ? query : "", ask);

  const start = useEffectEvent(async () => {
    let known: Choice<Entry[]>[] | undefined;
    try {
      if (isPerson(type)) {
        const people = await assignablePeople(issue.id);
        known = toChoices(type, people).map((choice, index) =>
          index === 0 ? { ...choice, hint: "You" } : choice,
        );
      } else {
        const options = await fieldOptions(issue.id, field.id);
        known = options ? toChoices(type, options) : undefined;
      }
      setChoices(known);
    } catch (error) {
      return setError(String(error));
    }
    if (known && !CHANGING.includes(type)) return;
    try {
      await ask("");
    } catch (error) {
      if (known) return;
      // Typing a new one works anyway.
      if (type === "labels") setChoices((found = []) => found);
      else setError(String(error));
    }
  });
  useEffect(() => {
    start();
  }, []);

  return {
    choices,
    /** Why there is nothing to choose from. */
    error,
    /** Why there can be more. */
    note: jira?.error && `Only what Fettle remembers. ${jira.error}`,
    /** Those whose name contains the query, and those that Jira finds in another way. */
    find: (choices: Choice<Entry[]>[], query: string) => {
      const ids = new Set(findChoices(choices, query).map(({ id }) => id));
      for (const id of jira?.found ?? []) ids.add(id);
      return choices.filter(({ id }) => ids.has(id));
    },
    search: (query: string) => setQuery(query.trim()),
  };
}
