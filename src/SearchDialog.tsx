import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { searchIssues, type Issue } from "./backend";
import { IssueList, rowId } from "./IssueList";

interface Props {
  /** Searches again whenever the saved issues are reloaded. */
  saved: Issue[] | undefined;
  onOpen: (id: string) => void;
  onClose: () => void;
}

export function SearchDialog({ saved, onOpen, onClose }: Props) {
  const listId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; issues: Issue[] }>();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [error, setError] = useState<string>();

  // Closing the dialog gives the focus back to where it was.
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    // A slow answer to an earlier query must not replace a newer one.
    let isCurrent = true;
    searchIssues(query).then(
      (issues) => {
        if (!isCurrent) return;
        setFound({ query, issues });
        setError(undefined);
      },
      (error) => {
        if (!isCurrent) return;
        setFound(undefined);
        setError(String(error));
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [query, saved]);

  const groups = useMemo(() => [{ issues: found?.issues ?? [] }], [found]);
  const lastIndex = (found?.issues.length ?? 0) - 1;
  // The results can shrink when the saved issues are reloaded.
  const index = Math.min(selectedIndex, lastIndex);
  const selected = found?.issues[index];

  function changeQuery(query: string) {
    setQuery(query);
    setSelectedIndex(0);
    const list = document.getElementById(listId);
    if (list) list.scrollTop = 0;
  }

  function openResult(id: string) {
    // The results may still belong to what was typed before.
    if (found?.query === query) onOpen(id);
  }

  function onKeyDown(event: KeyboardEvent) {
    // Enter and the arrow keys belong to the input method while it composes a character.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      if (selected) openResult(selected.id);
    } else if (event.key === "ArrowDown") {
      setSelectedIndex(Math.max(0, Math.min(index + 1, lastIndex)));
    } else if (event.key === "ArrowUp") {
      setSelectedIndex(Math.max(index - 1, 0));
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
      className="search"
      aria-label="Search issues"
      onCancel={onClose}
      onKeyDown={onKeyDown}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <div className="search-content">
        <input
          type="text"
          role="combobox"
          aria-expanded={selected !== undefined}
          aria-controls={listId}
          aria-activedescendant={selected && rowId(listId, selected.id)}
          placeholder="Search by key or summary"
          aria-label="Search by key or summary"
          spellCheck={false}
          value={query}
          onChange={(event) => changeQuery(event.target.value)}
        />
        {error !== undefined ? (
          <p role="alert">The search failed: {error}</p>
        ) : found?.issues.length === 0 ? (
          <p className="muted">No issue matches</p>
        ) : (
          <IssueList
            id={listId}
            label="Search results"
            groups={groups}
            selectedId={selected?.id}
            onOpen={openResult}
          />
        )}
      </div>
    </dialog>
  );
}
