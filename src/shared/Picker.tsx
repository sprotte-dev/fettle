import { useEffect, useId, useState, type ReactNode } from "react";
import { isRealMove } from "./hover";
import { Palette, rowId } from "./Palette";
import type { Anchor } from "./Popover";
import { finder } from "./text";
import "./Picker.css";

/** Nobody scrolls further than this, typing a name is faster. */
const MOST_ROWS = 100;

export interface Choice<T> {
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  /** Set for lists in which several can be chosen. */
  isChosen?: boolean;
  value: T;
}

interface Props<T> {
  label: string;
  anchor?: Anchor;
  /** Missing while they load. */
  choices: Choice<T>[] | undefined;
  /** What went wrong while loading or saving. */
  error?: string;
  /** While a choice is being saved. */
  isBusy?: boolean;
  /** Shown when there is nothing to choose. */
  empty: string;
  /** Closing the picker afterwards is up to the owner. */
  onChoose: (value: T) => void;
  onClose: () => void;
}

/** Choices in a small list next to what they change. Typing narrows them down. */
export function Picker<T>(props: Props<T>) {
  const { label, anchor, choices, error, isBusy, empty, onChoose, onClose } = props;
  const listId = useId();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);

  const matches = query.trim() ? findChoices(choices, query) : choices?.slice(0, MOST_ROWS);
  const selected = matches?.[index];
  const activeId = selected && rowId(listId, selected.id);
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <Palette
      label={label}
      placeholder={label}
      anchor={anchor}
      query={query}
      onQuery={(query) => {
        setQuery(query);
        setIndex(0);
      }}
      listId={listId}
      activeId={activeId}
      index={index}
      count={matches?.length ?? 0}
      onSelect={setIndex}
      onEnter={() => selected && onChoose(selected.value)}
      onClose={onClose}
    >
      {error !== undefined ? (
        <p role="alert">{error}</p>
      ) : matches?.length === 0 ? (
        <p className="muted">{choices?.length === 0 ? empty : "Nothing matches"}</p>
      ) : (
        <div id={listId} className="choices" role="listbox" aria-label={label} aria-busy={isBusy}>
          {matches?.map((choice, index) => (
            <div
              key={choice.id}
              id={rowId(listId, choice.id)}
              className="choice"
              role="option"
              aria-selected={choice === selected}
              aria-checked={choice.isChosen}
              onClick={() => onChoose(choice.value)}
              onPointerMove={(event) => isRealMove(event.nativeEvent) && setIndex(index)}
            >
              {choice.icon}
              <span>{choice.label}</span>
              {choice.hint && <span className="muted">{choice.hint}</span>}
              {choice.isChosen && <span className="chosen">✓</span>}
            </div>
          ))}
        </div>
      )}
    </Palette>
  );
}

function findChoices<T>(choices: Choice<T>[] | undefined, query: string) {
  const isFound = finder(query);
  return choices
    ?.filter(({ label, hint = "" }) => isFound(`${label} ${hint}`))
    .slice(0, MOST_ROWS);
}
