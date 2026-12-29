import { use, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import type { Issue } from "../backend";
import type { Rank } from "../lists/arrange";
import { ACTIONS, isActionKey, useActions } from "./actions";
import { Avatar } from "./Avatar";
import {
  chosenIn,
  FILTER_FIELDS,
  fieldNameKey,
  filterOptions,
  goneFrom,
  idOf,
  isFiltering,
  nameKey,
  NO_FILTER,
  withChosen,
  type Filter,
  type Filterable,
  type FilterField,
  type FilterOption,
} from "./filter";
import { PlusIcon } from "./icons";
import { isComposing } from "./keys";
import { useListFields, valueIn } from "./listFields";
import { Picker } from "./Picker";
import { MemoryContext } from "./saved";
import { StatusIcon } from "./StatusIcon";
import { tip } from "./Tooltip";
import "./FilterBar.css";

const NAMES: Record<FilterField, string> = {
  status: "Status",
  assignee: "Assignee",
  priority: "Priority",
  type: "Type",
  label: "Label",
};

const nameOf = (field: Filterable) => (typeof field === "string" ? NAMES[field] : field.name);

interface Props {
  /** All issues, including those the filter hides. They decide what can be chosen. */
  issues: Issue[];
  rank: Rank;
  filter: Filter;
  onChange: (filter: Filter) => void;
  /** Called when the user is done with the text field. */
  onLeave: () => void;
  /** Missing when there is nothing to save. */
  onSave?: () => void;
  textField: RefObject<HTMLInputElement | null>;
}

/** Narrows down a list or board, see `filterIssues`. */
export function FilterBar({ issues, rank, filter, onChange, onLeave, onSave, textField }: Props) {
  const [picker, setPicker] = useState<{ field: Filterable; anchor: Element }>();
  const { shell } = useActions();
  const { names } = use(MemoryContext);
  const chosen = useListFields();
  /** Another project can have other fields. */
  const filled = useMemo(
    () => chosen.filter(({ id }) => issues.some((issue) => valueIn(issue, id))),
    [chosen, issues],
  );
  const fields: Filterable[] = [
    ...FILTER_FIELDS,
    ...chosen.filter((field) => filled.includes(field) || chosenIn(filter, field).length > 0),
  ];

  function change(field: Filterable, values: string[]) {
    // Saved with the filter, for when the field is not in lists any more.
    if (typeof field === "object") names.set(fieldNameKey(field.id), field.name);
    onChange(withChosen(filter, field, values));
  }

  function onKeyDown(event: KeyboardEvent) {
    if (isComposing(event.nativeEvent)) return;
    if (!isActionKey(event, "close") && event.key !== "Enter" && event.key !== "ArrowDown") return;
    event.preventDefault();
    // Otherwise the window would handle the same key again.
    event.stopPropagation();
    onLeave();
    // When nothing matches, there is no list or board to take the focus.
    textField.current?.blur();
  }

  return (
    <div className="filter-bar" role="search" aria-label="Filter">
      <input
        ref={textField}
        type="text"
        aria-label="Filter by text"
        placeholder="Filter"
        spellCheck={false}
        value={filter.text}
        onChange={(event) => onChange({ ...filter, text: event.target.value })}
        onKeyDown={onKeyDown}
      />
      {fields.map((field) => (
        <button
          key={idOf(field)}
          type="button"
          aria-haspopup="dialog"
          aria-pressed={chosenIn(filter, field).length > 0}
          onClick={(event) => setPicker({ field, anchor: event.currentTarget })}
        >
          {nameOf(field)}{" "}
          {chosenIn(filter, field).length > 0 && (
            <Chosen issues={issues} field={field} filter={filter} />
          )}
        </button>
      ))}
      {goneFrom(filter, chosen).map((id) => (
        <button
          key={id}
          type="button"
          aria-haspopup="dialog"
          aria-pressed
          {...tip("Not in your lists any more. Choose it again to use this filter.")}
          onClick={(event) => shell.chooseFields(event.currentTarget)}
        >
          {names.get(fieldNameKey(id)) ?? "Unknown field"} <strong>missing</strong>
        </button>
      ))}
      <button
        type="button"
        className="icon-button"
        aria-haspopup="dialog"
        aria-label={ACTIONS.fields.name}
        {...tip(ACTIONS.fields.name)}
        onClick={(event) => shell.chooseFields(event.currentTarget)}
      >
        <PlusIcon />
      </button>
      {isFiltering(filter) && (
        <button type="button" onClick={() => onChange(NO_FILTER)}>
          Clear
        </button>
      )}
      {onSave && (
        <button type="button" {...tip(ACTIONS.saveFilter.name, "saveFilter")} onClick={onSave}>
          Save
        </button>
      )}
      {picker && (
        <FilterPicker
          {...picker}
          issues={issues}
          rank={rank}
          chosen={chosenIn(filter, picker.field)}
          onChange={(values) => change(picker.field, values)}
          onClose={() => setPicker(undefined)}
        />
      )}
    </div>
  );
}

interface ChosenProps {
  issues: Issue[];
  field: Filterable;
  filter: Filter;
}

/** The first chosen value and how many more there are. */
function Chosen({ issues, field, filter }: ChosenProps) {
  const options = useMemo(() => filterOptions(issues, field), [issues, field]);
  const { names } = use(MemoryContext);
  const [first, ...others] = chosenIn(filter, field);
  const name =
    options.find(({ value }) => value === first)?.name ??
    names.get(nameKey(idOf(field), first)) ??
    first;
  return (
    <strong>
      {name}
      {others.length > 0 && ` +${others.length}`}
    </strong>
  );
}

interface PickerProps {
  issues: Issue[];
  rank: Rank;
  field: Filterable;
  anchor: Element;
  chosen: string[];
  onChange: (values: string[]) => void;
  onClose: () => void;
}

/** Stays open, so that several values can be chosen. */
function FilterPicker({ issues, rank, field, anchor, chosen, onChange, onClose }: PickerProps) {
  const { names } = use(MemoryContext);
  const found = useMemo(() => filterOptions(issues, field, rank), [issues, field, rank]);
  const gone = chosen
    .filter((value) => !found.some((option) => option.value === value))
    .map((value): FilterOption => ({
      value,
      name: names.get(nameKey(idOf(field), value)) ?? value,
    }));
  const options = [...found, ...gone];

  function toggle({ value, name }: FilterOption) {
    names.set(nameKey(idOf(field), value), name);
    onChange(
      chosen.includes(value) ? chosen.filter((other) => other !== value) : [...chosen, value],
    );
  }
  return (
    <Picker
      label={nameOf(field)}
      anchor={anchor}
      choices={options.map((option) => ({
        id: option.value,
        label: option.name,
        icon: option.category ? (
          <StatusIcon status={{ name: option.name, category: option.category }} />
        ) : option.person !== undefined ? (
          <Avatar person={option.person} />
        ) : undefined,
        isChosen: chosen.includes(option.value),
        value: option,
      }))}
      empty="Nothing to choose"
      onChoose={toggle}
      onClose={onClose}
    />
  );
}
