import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

interface Props {
  label: string;
  placeholder: string;
  query: string;
  onQuery: (query: string) => void;
  /** The element with the results, and the selected row in it. */
  listId: string;
  activeId: string | undefined;
  index: number;
  count: number;
  onSelect: (index: number) => void;
  onEnter: () => void;
  onClose: () => void;
  children: ReactNode;
}

/** Lets the text field point screen readers to the selected row. */
export const rowId = (listId: string, id: string) => `${listId}-${id}`;

/** A dialog with a text field that stays focused while the arrow keys move through the results. */
export function Palette(props: Props) {
  const { label, placeholder, query, onQuery, listId, activeId, index, count } = props;
  const dialog = useRef<HTMLDialogElement>(null);

  // Closing the dialog gives the focus back to where it was.
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    // Enter and the arrow keys belong to the input method while it composes a character.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      props.onEnter();
    } else if (event.key === "ArrowDown") {
      props.onSelect(Math.max(0, Math.min(index + 1, count - 1)));
    } else if (event.key === "ArrowUp") {
      props.onSelect(Math.max(index - 1, 0));
    } else {
      return;
    }
    event.preventDefault();
    // Otherwise the window would handle the same key again.
    event.stopPropagation();
  }

  return (
    <dialog
      ref={dialog}
      className="palette"
      aria-label={label}
      onCancel={props.onClose}
      onKeyDown={onKeyDown}
      onClick={(event) => event.target === dialog.current && props.onClose()}
    >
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
    </dialog>
  );
}
