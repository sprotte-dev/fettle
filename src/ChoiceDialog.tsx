import { useEffect, useId, useState, type ReactNode } from "react";
import { Palette, rowId } from "./Palette";

/** Nobody scrolls further than this, typing a name is faster. */
const MOST_ROWS = 100;

export interface Choice<T> {
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  value: T;
}

interface Props<T> {
  label: string;
  /** Has to stay the same function between renders. */
  load: () => Promise<Choice<T>[]>;
  /** Rejects with a message for the user. */
  onChoose: (value: T) => Promise<unknown>;
  /** Shown when there is nothing to choose. */
  empty: string;
  onClose: () => void;
}

export function ChoiceDialog<T>({ label, load, onChoose, empty, onClose }: Props<T>) {
  const listId = useId();
  const [choices, setChoices] = useState<Choice<T>[]>();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string>();

  useEffect(() => {
    load().then(setChoices, (error) => setError(String(error)));
  }, [load]);

  const words = query.toLowerCase().split(/\s+/);
  const matches = choices
    ?.filter(({ label }) => words.every((word) => label.toLowerCase().includes(word)))
    .slice(0, MOST_ROWS);
  const selected = matches?.[index];
  const activeId = selected && rowId(listId, selected.id);
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  function choose({ value }: Choice<T>) {
    onChoose(value).then(onClose, (error) => setError(String(error)));
  }

  return (
    <Palette
      label={label}
      placeholder={label}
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
      onEnter={() => selected && choose(selected)}
      onClose={onClose}
    >
      {error !== undefined ? (
        <p role="alert">{error}</p>
      ) : matches?.length === 0 ? (
        <p className="muted">{choices?.length === 0 ? empty : "Nothing matches"}</p>
      ) : (
        <div id={listId} className="choices" role="listbox" aria-label={label}>
          {matches?.map((choice) => (
            <div
              key={choice.id}
              id={rowId(listId, choice.id)}
              className="choice"
              role="option"
              aria-selected={choice === selected}
              onClick={() => choose(choice)}
            >
              {choice.icon}
              <span>{choice.label}</span>
              {choice.hint && <span className="muted">{choice.hint}</span>}
            </div>
          ))}
        </div>
      )}
    </Palette>
  );
}
