// Everything that the user can enter into a field of any type. The owner decides what becomes of it.
import { useEffect, useEffectEvent, useState } from "react";
import type { Choice as Entry, FieldOption, FieldType, FieldValue, TimeTracking } from "../backend";
import type { OtherField } from "./actions";
import { Avatar } from "./Avatar";
import { toDay, toTime } from "./dates";
import { DayPicker } from "./DayPicker";
import { isPerson, NO_TIME, valueText } from "./fieldText";
import { findChoices, Picker, type Choice } from "./Picker";
import { useChoosing, useToggling, withNewLabel } from "./pickers";
import type { Anchor } from "./Popover";
import { typedUrl } from "./urls";
import { useJira } from "./useJira";
import { ValueForm } from "./ValueForm";

interface EntryChange {
  added: Entry[];
  removed: Entry[];
}

/** Where the choices for a field come from. */
export interface OptionSource {
  /** What Fettle remembers. The user comes first among people. `null` when it knows nothing. */
  known: () => Promise<FieldOption[] | null>;
  /** Asks Jira. */
  find: (query: string) => Promise<FieldOption[]>;
}

interface ValueInputProps {
  field: OtherField;
  /** Jira has no value yet that an empty one would have to replace. */
  isNew?: boolean;
  /** What it is for, for screen readers. */
  label: string;
  anchor?: Anchor;
  options: OptionSource;
  /** `null` empties the field. */
  onSave: (value: FieldValue | null) => Promise<unknown>;
  /** For fields with several entries, which all count at once. */
  onToggle: (change: EntryChange) => Promise<unknown>;
  onClose: () => void;
}

export function ValueInput(props: ValueInputProps) {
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
    // Long texts have an editor of their own, and Jira has one for everything else.
    case "longText":
    case "other":
      return null;
  }
}

/** Saves the only value of a field and then closes the input. */
function useSaving({ field, onSave, onClose }: ValueInputProps) {
  const choosing = useChoosing(onClose);
  const save = (value: FieldValue | null) =>
    choosing.run(async () => {
      if (value === null && field.isRequired) throw mustNotBeEmpty(field.name);
      await onSave(value);
    });
  return { ...choosing, save };
}

const mustNotBeEmpty = (name: string) => `Jira requires a value for ${name}.`;

function TextForm(props: ValueInputProps) {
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
      label={props.label}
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

function TimeForm(props: ValueInputProps) {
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
      (before, index) => texts[index] || (before && !props.isNew ? NO_TIME : null),
    );
    const isEmpty = texts.every((text) => !text) && !times.spent;
    void save(
      isEmpty ? null : { kind: "timeTracking", content: { ...times, estimate, remaining } },
    );
  }

  return (
    <ValueForm
      label={props.label}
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

function DateForm(props: ValueInputProps) {
  const { field, anchor, onClose } = props;
  const { save, error } = useSaving(props);
  return (
    <DayPicker
      label={props.label}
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

function DateTimeForm(props: ValueInputProps) {
  const { field, anchor, onClose } = props;
  const { save, error } = useSaving(props);
  const before = field.value?.kind === "time" ? new Date(field.value.content) : undefined;
  const [time, setTime] = useState(before ? toTime(before) : "09:00");
  return (
    <DayPicker
      label={props.label}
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
        void save({ kind: "time", content: chosen.toISOString() });
      }}
      onClose={onClose}
    />
  );
}

const toValue = (type: FieldType, content: Entry[]): FieldValue => ({
  kind: isPerson(type) ? "people" : "choices",
  content,
});

const entriesOf = (value: FieldValue | undefined): Entry[] =>
  value?.kind === "people" || value?.kind === "choices" ? value.content : [];

/** The value of a field after `onToggle`, or `null` when nothing is left. */
export function changeEntries(
  type: FieldType,
  value: FieldValue | undefined,
  { added, removed }: EntryChange,
) {
  const left = entriesOf(value).filter(({ id }) => !removed.some((entry) => entry.id === id));
  const entries = [...left, ...added];
  return entries.length > 0 ? toValue(type, entries) : null;
}

function EntryPicker(props: ValueInputProps) {
  const { field, anchor, onClose } = props;
  const { save, error, isBusy, clearError } = useSaving(props);
  const options = useOptions(props);
  const current = idOf(entriesOf(field.value));
  const others = options.choices?.filter(({ id }) => id !== current);
  const none: Choice<Entry[]> = { id: "", label: "None", value: [] };
  return (
    <Picker
      label={props.label}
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
function EntriesPicker(props: ValueInputProps) {
  const { field, anchor, onClose } = props;
  const { name, type, isRequired } = field;
  const [first] = useState(() => entriesOf(field.value));
  const { chosen, toggle, error, setError } = useToggling(
    first,
    (entry) => entry.id,
    props.onToggle,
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
    else void toggle(entry);
  }

  return (
    <Picker
      label={props.label}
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

/** Most work goes into a version that is still to come. */
const SECTIONS = ["Unreleased", "Released"];

/** The heading for a version. Other options have none. */
export const sectionOf = (isReleased: boolean | undefined) =>
  isReleased === undefined ? undefined : SECTIONS[Number(isReleased)];

/** The options of a cascade, with those below each of them right after it. */
const toChoices = (type: FieldType, options: FieldOption[]) =>
  options.flatMap(({ id, name, below = [], isReleased }) => {
    const option = { id, name };
    const section = sectionOf(isReleased);
    return [[option], ...below.map((other) => [option, other])].map((entries) => ({
      ...toChoice(type, entries),
      section,
    }));
  });

export const inSections = <T,>(choices: Choice<T>[]) =>
  choices.toSorted((a, b) => rank(a) - rank(b));

const rank = ({ section = "" }: Choice<unknown>) => SECTIONS.indexOf(section);

/** Fields with more options than Jira sends at once. */
const SEARCHED: FieldType[] = ["person", "people", "labels", "group", "groups", "team"];
/** Fields whose options change too often to rely on what Fettle remembers. */
const CHANGING: FieldType[] = [
  "labels",
  "group",
  "groups",
  "team",
  "sprint",
  "version",
  "versions",
];

/**
 * What the user can choose: at once what Fettle remembers, and then what Jira finds. Without a
 * connection, the first part still works.
 */
function useOptions({ field: { type }, options: source }: ValueInputProps) {
  const [choices, setChoices] = useState<Choice<Entry[]>[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");

  /** Updates the choices with what Jira finds and returns the IDs of it. */
  async function ask(query: string) {
    const loaded = toChoices(type, await source.find(query));
    setChoices((known = []) => {
      const choices = new Map(known.map((choice) => [choice.id, choice]));
      for (const choice of loaded) {
        choices.set(choice.id, { ...choices.get(choice.id), ...choice });
      }
      return [...choices.values()];
    });
    setError(undefined);
    return loaded.map(({ id }) => id);
  }
  const jira = useJira(SEARCHED.includes(type) ? query : "", ask);

  const start = useEffectEvent(async () => {
    let known: Choice<Entry[]>[] | undefined;
    try {
      const options = await source.known();
      known = options ? toChoices(type, options) : undefined;
      if (isPerson(type) && known?.[0]) known[0].hint = "You";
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
    void start();
  }, []);

  return {
    choices: choices && inSections(choices),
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
