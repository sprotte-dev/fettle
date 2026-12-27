import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { searchIssues, type Issue } from "./backend";
import { IssueList, rowId } from "./IssueList";

interface Props {
  onOpen: (id: string) => void;
  onClose: () => void;
}

export function SearchDialog({ onOpen, onClose }: Props) {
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
        setSelectedIndex(0);
      },
      (error) => isCurrent && setError(String(error)),
    );
    return () => {
      isCurrent = false;
    };
  }, [query]);

  const groups = useMemo(() => [{ issues: found?.issues ?? [] }], [found]);
  const selected = found?.issues[selectedIndex];

  function onKeyDown(event: KeyboardEvent) {
    // Enter and the arrow keys belong to the input method while it composes a character.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      // The results may still belong to what was typed before.
      if (selected && found?.query === query) onOpen(selected.id);
    } else if (event.key === "ArrowDown") {
      setSelectedIndex(Math.max(0, Math.min(selectedIndex + 1, (found?.issues.length ?? 0) - 1)));
    } else if (event.key === "ArrowUp") {
      setSelectedIndex(Math.max(selectedIndex - 1, 0));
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
          onChange={(event) => setQuery(event.target.value)}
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
            onOpen={onOpen}
          />
        )}
      </div>
    </dialog>
  );
}
