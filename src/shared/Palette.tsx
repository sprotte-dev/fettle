import type { KeyboardEvent, ReactNode } from "react";
import { isComposing, isForTab } from "./keys";
import { Popover, type Anchor } from "./Popover";

/** Next to an anchor. */
const WIDTH = 280;
const HEIGHT = 360;

interface Props {
  label: string;
  placeholder: string;
  anchor?: Anchor;
  /** Next to an anchor, for longer texts than usual. */
  width?: number;
  /** The most it takes next to an anchor, for lists that should be seen as a whole. */
  height?: number;
  query: string;
  onQuery: (query: string) => void;
  /** The elements with the results, and the selected row in one of them. */
  listId: string;
  activeId: string | undefined;
  index: number;
  count: number;
  onSelect: (index: number) => void;
  /** Can return whether something was chosen from a list that may stay open. */
  onEnter: (inTab: boolean, withShift: boolean) => boolean | void;
  onClose: () => void;
  /** Above the text field and below the results. */
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * Lets the text field point screen readers to the selected row. A space would end the ID, and a query
 * has some.
 */
export const rowId = (listId: string, id: string) => `${listId}-${id}`.replace(/\s/g, "_");

/** A text field that stays focused while the arrow keys move through the results. */
export function Palette(props: Props) {
  const {
    label,
    placeholder,
    anchor,
    width = WIDTH,
    height = HEIGHT,
    query,
    onQuery,
    listId,
    activeId,
    index,
    count,
  } = props;

  function onKeyDown(event: KeyboardEvent) {
    // Enter and the arrow keys belong to the input method while it composes a character.
    if (isComposing(event.nativeEvent)) return;
    if (event.target instanceof HTMLButtonElement) return;
    if (event.key === "Enter") {
      const hasChosen = props.onEnter(isForTab(event), event.shiftKey);
      // When the list stays open to choose more, the next text replaces this one.
      if (hasChosen && event.target instanceof HTMLInputElement) event.target.select();
    } else if (event.key === "ArrowDown") {
      if (count) props.onSelect(Math.max(0, Math.min(index + 1, count - 1)));
    } else if (event.key === "ArrowUp") {
      if (count) props.onSelect(Math.max(index - 1, 0));
    } else {
      return;
    }
    event.preventDefault();
    // Otherwise the window would handle the same key again.
    event.stopPropagation();
  }

  return (
    <Popover
      label={label}
      className="palette"
      anchor={anchor}
      size={{ width, height }}
      onKeyDown={onKeyDown}
      onClose={props.onClose}
    >
      {props.header}
      <div className="palette-content">
        <input
          type="text"
          role="combobox"
          aria-expanded={activeId !== undefined}
          aria-controls={listId}
          aria-activedescendant={activeId}
          placeholder={placeholder}
          aria-label={placeholder}
          spellCheck={false}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
        />
        {props.children}
      </div>
      {props.footer}
    </Popover>
  );
}
