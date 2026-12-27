import { useEffect, useId, useMemo, useState } from "react";
import { searchIssues, type Issue } from "./backend";
import { IssueList } from "./IssueList";
import { Palette, rowId } from "./Palette";

interface Props {
  /** Searches again whenever the saved issues are reloaded. */
  saved: Issue[] | undefined;
  onOpen: (id: string) => void;
  onClose: () => void;
}

export function SearchDialog({ saved, onOpen, onClose }: Props) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; issues: Issue[] }>();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [error, setError] = useState<string>();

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
  const count = found?.issues.length ?? 0;
  // The results can shrink when the saved issues are reloaded.
  const index = Math.min(selectedIndex, count - 1);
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

  return (
    <Palette
      label="Search issues"
      placeholder="Search by key or summary"
      query={query}
      onQuery={changeQuery}
      listId={listId}
      activeId={selected && rowId(listId, selected.id)}
      index={index}
      count={count}
      onSelect={setSelectedIndex}
      onEnter={() => selected && openResult(selected.id)}
      onClose={onClose}
    >
      {error !== undefined ? (
        <p role="alert">The search failed: {error}</p>
      ) : found?.issues.length === 0 ? (
        <p className="muted">No issue matches</p>
      ) : (
        <IssueList
          id={listId}
          label="Search results"
          groups={groups}
          selected={selected}
          onOpen={openResult}
        />
      )}
    </Palette>
  );
}
