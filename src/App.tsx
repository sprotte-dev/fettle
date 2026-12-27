import { useEffect, useMemo, useState } from "react";
import { listIssues, type Issue } from "./backend";
import { groupByStatus, IssueList } from "./IssueList";
import { IssueView } from "./IssueView";
import { SearchDialog } from "./SearchDialog";

export function App() {
  const { issues, error } = useSavedIssues();
  const [selectedId, setSelectedId] = useState<string>();
  const [isIssueOpen, setIssueOpen] = useState(false);
  const [isSearchOpen, setSearchOpen] = useState(false);

  const groups = useMemo(() => groupByStatus(issues ?? []), [issues]);
  const ordered = useMemo(() => groups.flatMap((group) => group.issues), [groups]);
  const savedIndex = ordered.findIndex((issue) => issue.id === selectedId);
  const selectedIndex = Math.max(savedIndex, 0);
  const selected: Issue | undefined = ordered[selectedIndex];
  // Otherwise the next selected issue would open by itself.
  if (isIssueOpen && issues && savedIndex < 0) setIssueOpen(false);
  const openIssue = isIssueOpen ? selected : undefined;

  function select(index: number) {
    const target = ordered[Math.min(Math.max(index, 0), ordered.length - 1)];
    if (target) setSelectedId(target.id);
  }

  function open(id: string) {
    setSelectedId(id);
    setIssueOpen(true);
    setSearchOpen(false);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey && event.key === "k") {
        event.preventDefault();
        setSearchOpen((isOpen) => !isOpen);
        return;
      }
      if (isSearchOpen || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Enter" && event.target instanceof HTMLButtonElement) return;

      const action = openIssue ? issueKeys[event.key] : listKeys[event.key];
      if (action) {
        event.preventDefault();
        action();
      }
    }

    const next = () => select(selectedIndex + 1);
    const previous = () => select(selectedIndex - 1);
    const issueKeys: Record<string, () => void> = {
      j: next,
      k: previous,
      Escape: () => setIssueOpen(false),
    };
    const listKeys: Record<string, () => void> = {
      j: next,
      k: previous,
      ArrowDown: next,
      ArrowUp: previous,
      Home: () => select(0),
      End: () => select(ordered.length - 1),
      Enter: () => selected && open(selected.id),
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <>
      {/* The list stays mounted behind an open issue, so going back is instant and keeps the
          scroll position. */}
      <div className="screen" inert={openIssue !== undefined}>
        <header className="toolbar" data-tauri-drag-region="deep">
          <h1>Assigned to me</h1>
          <button className="search-button" onClick={() => setSearchOpen(true)}>
            Search <kbd>⌘K</kbd>
          </button>
        </header>
        {error !== undefined ? (
          <Message title="Your issues could not be loaded" text={error} />
        ) : issues?.length === 0 ? (
          <Message
            title="No issues saved"
            text="Run fettle-cli fetch in the terminal, then come back to this window."
          />
        ) : (
          <IssueList
            id="assigned"
            label="Assigned to me"
            isFocused={openIssue === undefined}
            groups={groups}
            selectedId={selected?.id}
            onOpen={open}
          />
        )}
        <Shortcuts keys={[["↑ ↓", "Move"], ["↵", "Open"]]} />
      </div>

      {openIssue && (
        <div className="screen">
          <header className="toolbar" data-tauri-drag-region="deep">
            <button onClick={() => setIssueOpen(false)}>‹ Assigned to me</button>
            <span className="position">
              {selectedIndex + 1} of {ordered.length}
            </span>
          </header>
          <IssueView key={openIssue.id} issue={openIssue} />
          <Shortcuts keys={[["J", "Next"], ["K", "Previous"], ["Esc", "Back"]]} />
        </div>
      )}

      {isSearchOpen && (
        <SearchDialog onOpen={open} onClose={() => setSearchOpen(false)} />
      )}
    </>
  );
}

/** Loads the issues at the start and again whenever the window gets focus. */
function useSavedIssues() {
  const [state, setState] = useState<{ issues?: Issue[]; error?: string }>({});

  useEffect(() => {
    const load = () =>
      listIssues().then(
        (issues) => setState({ issues }),
        (error) => setState({ error: String(error) }),
      );
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);

  return state;
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <div className="message" role="status">
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}

function Shortcuts({ keys }: { keys: [key: string, action: string][] }) {
  return (
    <footer className="shortcuts">
      {keys.map(([key, action]) => (
        <span key={key}>
          <kbd>{key}</kbd> {action}
        </span>
      ))}
    </footer>
  );
}
