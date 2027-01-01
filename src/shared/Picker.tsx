import { useEffect, useId, useState, type ReactNode } from "react";
import { isRealMove } from "./hover";
import { keyLabel } from "./keys";
import { Palette, rowId } from "./Palette";
import type { Anchor } from "./Popover";
import { finder } from "./text";
import "./Picker.css";

/** Nobody scrolls further than this, typing a name is faster. */
export const MOST_ROWS = 100;

export interface Choice<T> {
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  /** Shown after the hint. Typing does not search it. */
  remark?: string;
  /** Set for lists in which several can be chosen. "mixed" when it is only for some issues. */
  isChosen?: boolean | "mixed";
  /** Whether `onMore` can ask for more than the choice. */
  hasMore?: boolean;
  /** The heading it is below, if the list has several parts. Typing searches it too. */
  section?: string;
  value: T;
}

interface Props<T> {
  label: string;
  /** In the empty text field. By default, the label. */
  placeholder?: string;
  anchor?: Anchor;
  /** Missing while they load. */
  choices: Choice<T>[] | undefined;
  /** Finds the choices for what is typed. By default, those whose label contains it. */
  find?: (query: string) => Choice<T>[] | undefined;
  onQuery?: (query: string) => void;
  width?: number;
  height?: number;
  /** What went wrong while loading or saving. */
  error?: string;
  /** While a choice is being saved. */
  isBusy?: boolean;
  /** Below the choices. */
  note?: string;
  /** Shown when there is nothing to choose. */
  empty: string;
  /** Above the text field and below the choices. */
  header?: ReactNode;
  footer?: ReactNode;
  /** Closing the picker afterwards is up to the owner. */
  onChoose: (value: T) => void;
  /** The other thing to do with a choice, for example to fill in more fields. */
  onMore?: (value: T) => void;
  moreLabel?: string;
  onClose: () => void;
}

export function Picker<T>(props: Props<T>) {
  const { label, anchor, choices, error, isBusy, note, empty, onChoose, onMore, onClose } = props;
  const { moreLabel = "More fields" } = props;
  const { find = (query) => choices && findChoices(choices, query), onQuery } = props;
  const listId = useId();
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<{ index: number; id?: string }>({ index: 0 });

  const matches =
    error !== undefined ? undefined : query.trim() ? find(query) : choices?.slice(0, MOST_ROWS);
  // What Jira sends later can change the order, and the user still means the same choice.
  const moved = matches?.findIndex(({ id }) => id === highlighted.id) ?? -1;
  const index = moved === -1 ? highlighted.index : moved;
  const setIndex = (index: number) => setHighlighted({ index, id: matches?.[index]?.id });
  const selected = matches?.[index];
  const activeId = selected && rowId(listId, selected.id);
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const sections = [...new Set(matches?.map(({ section }) => section))];
  const rowsOf = (section: string | undefined) =>
    matches?.map(
      (choice, index) =>
        choice.section === section && (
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
            {choice.remark && <span className="muted">{choice.remark}</span>}
            {choice.isChosen === true && <span className="chosen">✓</span>}
            {choice.hasMore && choice === selected && (
              <span
                className="more muted"
                onClick={(event) => {
                  event.stopPropagation();
                  onMore?.(choice.value);
                }}
              >
                {moreLabel} <kbd>{keyLabel("shift+Enter")}</kbd>
              </span>
            )}
          </div>
        ),
    );

  return (
    <Palette
      label={label}
      placeholder={props.placeholder ?? label}
      anchor={anchor}
      width={props.width}
      height={props.height}
      query={query}
      onQuery={(query) => {
        setQuery(query);
        setHighlighted({ index: 0 });
        onQuery?.(query);
      }}
      listId={listId}
      activeId={activeId}
      index={index}
      count={matches?.length ?? 0}
      onSelect={setIndex}
      onEnter={(_, withShift) => {
        if (withShift && selected?.hasMore) onMore?.(selected.value);
        else if (selected) onChoose(selected.value);
        return selected !== undefined;
      }}
      onClose={onClose}
      header={props.header}
      footer={props.footer}
    >
      {error !== undefined ? (
        <p role="alert">{error}</p>
      ) : matches?.length === 0 ? (
        <p className="muted">{choices?.length === 0 ? empty : "Nothing matches"}</p>
      ) : (
        <div
          id={listId}
          className="choices"
          role="listbox"
          aria-label={label}
          aria-busy={isBusy}
          // The text field keeps the focus.
          onMouseDown={(event) => event.preventDefault()}
        >
          {sections.map((section) =>
            section === undefined ? (
              rowsOf(section)
            ) : (
              <div key={section} className="choice-section" role="group" aria-label={section}>
                <h3 aria-hidden="true">{section}</h3>
                {rowsOf(section)}
              </div>
            ),
          )}
        </div>
      )}
      {note && (
        <p className="note muted" role="status">
          {note}
        </p>
      )}
    </Palette>
  );
}

export function findChoices<T>(choices: Choice<T>[], query: string) {
  const isFound = finder(query);
  return choices
    .filter(({ section = "", label, hint = "" }) => isFound(`${section} ${label} ${hint}`))
    .slice(0, MOST_ROWS);
}
