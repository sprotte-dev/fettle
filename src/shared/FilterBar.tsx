import { use, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import type { Issue } from "../backend";
import type { Rank } from "../lists/arrange";
import { ACTIONS, isActionKey } from "./actions";
import { Avatar } from "./Avatar";
import {
  FILTER_FIELDS,
  filterOptions,
  isFiltering,
  nameKey,
  NONE,
  NO_FILTER,
  type Filter,
  type FilterField,
  type FilterOption,
} from "./filter";
import { isComposing } from "./keys";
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
  const [picker, setPicker] = useState<{ field: FilterField; anchor: Element }>();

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
      {FILTER_FIELDS.map((field) => (
        <button
          key={field}
          type="button"
          aria-haspopup="dialog"
          aria-pressed={filter[field].length > 0}
          onClick={(event) => setPicker({ field, anchor: event.currentTarget })}
        >
          {NAMES[field]}{" "}
          {filter[field].length > 0 && <Chosen issues={issues} field={field} filter={filter} />}
        </button>
      ))}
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
          chosen={filter[picker.field]}
          onChange={(values) => onChange({ ...filter, [picker.field]: values })}
          onClose={() => setPicker(undefined)}
        />
      )}
    </div>
  );
}

interface ChosenProps {
  issues: Issue[];
  field: FilterField;
  filter: Filter;
}

/** The first chosen value and how many more there are. */
function Chosen({ issues, field, filter }: ChosenProps) {
  const options = useMemo(() => filterOptions(issues, field), [issues, field]);
  const { names } = use(MemoryContext);
  const [first, ...others] = filter[field];
  const name =
    options.find(({ value }) => value === first)?.name ??
    names.get(nameKey(field, first)) ??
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
  field: FilterField;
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
      name: names.get(nameKey(field, value)) ?? value,
    }));
  const options = [...found, ...gone];

  function toggle({ value, name }: FilterOption) {
    names.set(nameKey(field, value), name);
    onChange(
      chosen.includes(value) ? chosen.filter((other) => other !== value) : [...chosen, value],
    );
  }
  return (
    <Picker
      label={NAMES[field]}
      anchor={anchor}
      choices={options.map((option) => ({
        id: option.value,
        label: option.name,
        icon: option.category ? (
          <StatusIcon status={{ name: option.name, category: option.category }} />
        ) : field === "assignee" ? (
          <Avatar person={option.value === NONE ? null : { id: option.value, name: option.name }} />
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
