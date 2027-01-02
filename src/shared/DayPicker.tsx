import { useState, type KeyboardEvent, type MouseEvent } from "react";
import { longDay, moveDay, parseDay, toDate, toDay } from "./dates";
import { isComposing } from "./keys";
import { Popover, type Anchor } from "./Popover";
import "./DayPicker.css";

const SIZE = { width: 248, height: 340 };
const SIZE_WITH_TIME = { width: 248, height: 372 };
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const month = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
const inRange = (day: string) => day.length === 10 && !day.startsWith("0000");

const MOVES: Record<string, { days?: number; months?: number }> = {
  ArrowUp: { days: -7 },
  ArrowDown: { days: 7 },
  PageUp: { months: -1 },
  PageDown: { months: 1 },
};
/** Only while nothing is typed, because they also move through the text. */
const SIDEWAYS: typeof MOVES = { ArrowLeft: { days: -1 }, ArrowRight: { days: 1 } };

interface Props {
  label: string;
  /** What the day is for, like "due date". */
  name: string;
  /** The day it has now, like "2027-01-31". */
  value: string | null;
  /** The time that belongs to the day, like "14:30". */
  time?: { value: string; onChange: (time: string) => void };
  /** Whether there has to be a day. */
  isRequired?: boolean;
  anchor?: Anchor;
  /** Why the last choice could not be saved. */
  error?: string;
  /** Another day is shown now, so the error is out of date. */
  onEdit?: () => void;
  /** Closing the picker afterwards is up to the owner. */
  onChoose: (day: string | null) => void;
  onClose: () => void;
}

/** A month to click on. Typing a day works as well, see `parseDay`. */
export function DayPicker(props: Props) {
  const { label, name, value, time, isRequired, anchor, error, onEdit, onChoose, onClose } = props;
  const today = toDay(new Date());
  const [day, setDay] = useState(value ?? today);
  const [query, setQuery] = useState("");
  /** What Enter chooses. */
  const chosen = query.trim() ? parseDay(query) : day;
  const shown = chosen ?? day;

  function move(by: { days?: number; months?: number }) {
    const next = moveDay(shown, by);
    if (!inRange(next)) return;
    setDay(next);
    setQuery("");
    onEdit?.();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (isComposing(event.nativeEvent) || !(event.target instanceof HTMLInputElement)) return;
    // The arrow keys change the time as well.
    const isDay = event.target.type === "text";
    const by = isDay ? (MOVES[event.key] ?? (query ? undefined : SIDEWAYS[event.key])) : undefined;
    if (by) move(by);
    else if (event.key !== "Enter") return;
    else if (chosen !== undefined && !(chosen === null && isRequired)) onChoose(chosen);
    event.preventDefault();
    // Otherwise the window would handle the same key again.
    event.stopPropagation();
  }

  return (
    <Popover
      label={label}
      className="palette day-picker"
      anchor={anchor}
      size={time ? SIZE_WITH_TIME : SIZE}
      onKeyDown={onKeyDown}
      onClose={onClose}
    >
      <input
        type="text"
        aria-label={label}
        placeholder="fri, 31 jan, in 2 weeks"
        spellCheck={false}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          onEdit?.();
        }}
      />
      <p role={error === undefined ? "status" : "alert"}>
        {error ??
          (chosen === undefined
            ? "Fettle does not know this day"
            : chosen === null
              ? `No ${name}`
              : longDay(chosen))}
      </p>
      {time && (
        <label className="time">
          Time{" "}
          <input
            type="time"
            value={time.value}
            onChange={(event) => time.onChange(event.target.value)}
          />
        </label>
      )}
      <header onMouseDown={keepFocus}>
        <strong>{month.format(toDate(shown))}</strong>
        <button type="button" aria-label="Previous month" onClick={() => move({ months: -1 })}>
          ‹
        </button>
        <button type="button" aria-label="Next month" onClick={() => move({ months: 1 })}>
          ›
        </button>
      </header>
      <div className="days" onMouseDown={keepFocus}>
        {WEEKDAYS.map((name) => (
          <span key={name} className="muted" aria-hidden>
            {name}
          </span>
        ))}
        {daysAround(shown).map((day) => {
          if (!inRange(day)) return <span key={day} aria-hidden />;
          return (
            <button
              key={day}
              type="button"
              tabIndex={-1}
              aria-label={longDay(day)}
              aria-pressed={day === chosen}
              aria-current={day === today ? "date" : undefined}
              data-outside={day.slice(0, 7) !== shown.slice(0, 7) || undefined}
              onClick={() => onChoose(day)}
            >
              {Number(day.slice(8))}
            </button>
          );
        })}
      </div>
      {value !== null && !isRequired && (
        <button type="button" className="clear" onClick={() => onChoose(null)}>
          Remove {name}
        </button>
      )}
    </Popover>
  );
}

/** After a click on a button, typing still goes to the text field. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

/** Six weeks from Monday on, so that the picker keeps its height. */
function daysAround(day: string) {
  const first = `${day.slice(0, 7)}-01`;
  const start = moveDay(first, { days: -((toDate(first).getDay() + 6) % 7) });
  return Array.from({ length: 42 }, (_, index) => moveDay(start, { days: index }));
}
