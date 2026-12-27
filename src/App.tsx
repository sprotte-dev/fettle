import { useEffect, useMemo, useRef, useState } from "react";
import {
  changeIssue,
  discardChange,
  retryChange,
  type Changes,
  type Edit,
  type Issue,
  type SyncStatus,
} from "./backend";
import { AssigneeDialog, StatusDialog } from "./ChangeDialogs";
import { shortDate } from "./dates";
import { groupByStatus, IssueList } from "./IssueList";
import { IssueView } from "./IssueView";
import { RejectedChanges } from "./RejectedChanges";
import { SearchDialog } from "./SearchDialog";
import { useSavedIssues } from "./useSavedIssues";

type ViewId = "assigned" | "sprint";

interface View {
  id: ViewId;
  title: string;
  contains: (issue: Issue) => boolean;
  showsAssignee?: boolean;
  empty: { title: string; text: string };
}

const VIEWS: View[] = [
  {
    id: "assigned",
    title: "Assigned to me",
    contains: (issue) => issue.isMine,
    empty: { title: "Nothing assigned to you", text: "New issues appear here by themselves." },
  },
  {
    id: "sprint",
    title: "Current sprint",
    contains: (issue) => issue.inSprint,
    showsAssignee: true,
    empty: {
      title: "No current sprint",
      text: "The issues of a running sprint appear here once one of them is assigned to you.",
    },
  },
];

const VIEW_KEYS = VIEWS.map((_, index) => `⌘${index + 1}`).join(" ");

export function App() {
  const { issues, changes, error, sync, reload } = useSavedIssues();
  const [viewId, setViewId] = useState<ViewId>("assigned");
  const [selectedIds, setSelectedIds] = useState<Partial<Record<ViewId, string>>>({});
  /** Usually the selected issue. The search also finds some that are in neither list. */
  const [openId, setOpenId] = useState<string>();
  const [isSearchOpen, setSearchOpen] = useState(false);
  /** Keeps its issue even if a sync moves the selection meanwhile. */
  const [dialog, setDialog] = useState<{ field: "status" | "assignee"; issue: Issue }>();
  const commentField = useRef<HTMLTextAreaElement>(null);

  const view = VIEWS.find((view) => view.id === viewId)!;
  const groups = useMemo(
    () => groupByStatus((issues ?? []).filter(view.contains)),
    [issues, view],
  );
  const ordered = useMemo(() => groups.flatMap((group) => group.issues), [groups]);
  const selectedIndex = ordered.findIndex((issue) => issue.id === selectedIds[viewId]);
  const selected: Issue | undefined = ordered[selectedIndex];
  const openIssue = openId === undefined ? undefined : issues?.find(({ id }) => id === openId);

  // At the start, and when the selected issue disappears. Fixing the selection to an issue also
  // keeps it in place when a sync puts another one at the top.
  if (issues && !selected && ordered.length > 0) setSelected(viewId, ordered[0].id);
  if (issues && openId !== undefined && !openIssue) setOpenId(undefined);

  function setSelected(viewId: ViewId, id: string) {
    setSelectedIds((current) => ({ ...current, [viewId]: id }));
  }

  function select(index: number) {
    const target = ordered[Math.min(Math.max(index, 0), ordered.length - 1)];
    if (!target) return;
    setSelected(viewId, target.id);
    if (openIssue) setOpenId(target.id);
  }

  function showView(id: ViewId) {
    setViewId(id);
    setOpenId(undefined);
  }

  function open(id: string, target = viewId) {
    setViewId(target);
    setSelected(target, id);
    setOpenId(id);
  }

  async function change(issue: Issue, edit: Edit) {
    await changeIssue(issue.id, edit);
    const issues = await reload();
    const index = ordered.findIndex(({ id }) => id === issue.id);
    const hasLeftList =
      index >= 0 && !issues.some((changed) => changed.id === issue.id && view.contains(changed));
    if (!hasLeftList) return;
    // Continue with the issue that takes its place.
    const next = ordered[index + 1] ?? ordered[index - 1];
    if (next) setSelected(viewId, next.id);
    setOpenId(undefined);
  }

  async function openFound(id: string) {
    const isFound = (issue: Issue) => issue.id === id;
    // The search reads the database directly and can know issues the list does not have yet.
    const issue = issues?.find(isFound) ?? (await reload()).find(isFound);
    const target = [view, ...VIEWS].find((view) => issue && view.contains(issue));
    if (target) open(id, target.id);
    else if (issue) setOpenId(id);
    setSearchOpen(false);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (dialog) return;
      if (event.metaKey && event.key === "k") {
        event.preventDefault();
        setSearchOpen((isOpen) => !isOpen);
        return;
      }
      if (isSearchOpen) return;
      const shortcutView = event.metaKey && VIEWS[Number(event.key) - 1];
      if (shortcutView) {
        event.preventDefault();
        showView(shortcutView.id);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof HTMLTextAreaElement) return;
      if (event.key === "Enter" && event.target instanceof HTMLButtonElement) return;

      const action = openIssue ? issueKeys[event.key] : listKeys[event.key];
      if (action) {
        event.preventDefault();
        action();
      }
    }

    const next = () => select(selectedIndex + 1);
    const previous = () => select(selectedIndex - 1);
    const target = openIssue ?? selected;
    const changeKeys: Record<string, () => void> = {
      s: () => target && setDialog({ field: "status", issue: target }),
      a: () => target && setDialog({ field: "assignee", issue: target }),
    };
    const issueKeys: Record<string, () => void> = {
      ...changeKeys,
      c: () => commentField.current?.focus(),
      j: next,
      k: previous,
      Escape: () => setOpenId(undefined),
    };
    const listKeys: Record<string, () => void> = {
      ...changeKeys,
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

  const closeDialog = () => setDialog(undefined);
  const footer = {
    sync,
    changes,
    onRetry: (id: number) => retryChange(id).then(reload),
    onDiscard: (id: number) => discardChange(id).then(reload),
  };

  return (
    <>
      {/* The list stays mounted behind an open issue, so going back is instant and keeps the
          scroll position. */}
      <div className="screen" inert={openIssue !== undefined}>
        <header className="toolbar" data-tauri-drag-region="deep">
          <nav>
            {VIEWS.map(({ id, title }) => (
              <button
                key={id}
                aria-current={id === viewId ? "page" : undefined}
                onClick={() => showView(id)}
              >
                {title}
              </button>
            ))}
          </nav>
          <button className="search-button" onClick={() => setSearchOpen(true)}>
            Search <kbd>⌘K</kbd>
          </button>
        </header>
        {error !== undefined ? (
          <Message title="Your issues could not be loaded" text={error} />
        ) : issues && ordered.length === 0 ? (
          <EmptyList view={view} sync={sync} />
        ) : (
          <IssueList
            id={viewId}
            label={view.title}
            showsAssignee={view.showsAssignee}
            isFocused={openIssue === undefined}
            groups={groups}
            selected={selected}
            onOpen={open}
          />
        )}
        <Footer
          keys={[
            ["↑ ↓", "Move"],
            ["↵", "Open"],
            ["S", "Status"],
            ["A", "Assign"],
            [VIEW_KEYS, "Switch list"],
          ]}
          {...footer}
        />
      </div>

      {openIssue && (
        <div className="screen">
          <header className="toolbar" data-tauri-drag-region="deep">
            <button onClick={() => setOpenId(undefined)}>‹ {view.title}</button>
            {openIssue === selected && (
              <span className="position">
                {selectedIndex + 1} of {ordered.length}
              </span>
            )}
          </header>
          <IssueView
            key={openIssue.id}
            issue={openIssue}
            commentField={commentField}
            onComment={(text) => change(openIssue, { field: "comment", value: text })}
          />
          <Footer
            keys={[
              ["J", "Next"],
              ["K", "Previous"],
              ["S", "Status"],
              ["A", "Assign"],
              ["C", "Comment"],
              ["Esc", "Back"],
            ]}
            {...footer}
          />
        </div>
      )}

      {dialog?.field === "status" && (
        <StatusDialog issue={dialog.issue} onChange={change} onClose={closeDialog} />
      )}
      {dialog?.field === "assignee" && (
        <AssigneeDialog issue={dialog.issue} onChange={change} onClose={closeDialog} />
      )}
      {isSearchOpen && (
        <SearchDialog saved={issues} onOpen={openFound} onClose={() => setSearchOpen(false)} />
      )}
    </>
  );
}

function EmptyList({ view, sync }: { view: View; sync: SyncStatus | undefined }) {
  if (sync?.lastSync) return <Message {...view.empty} />;
  if (sync?.error) return <Message title="No issues yet" text={sync.error} />;
  return <Message title="Loading your issues" text="The first time can take a moment." />;
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <div className="message" role="status">
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}

interface FooterProps {
  keys: [key: string, action: string][];
  sync: SyncStatus | undefined;
  changes: Changes | undefined;
  onRetry: (id: number) => Promise<unknown>;
  onDiscard: (id: number) => Promise<unknown>;
}

function Footer({ keys, sync, changes, onRetry, onDiscard }: FooterProps) {
  const waiting = changes?.waiting;
  const state = [
    waiting && (waiting === 1 ? "1 change waiting." : `${waiting} changes waiting.`),
    sync?.error,
    sync?.lastSync && `Synced ${shortDate(sync.lastSync)}`,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div>
      <RejectedChanges rejected={changes?.rejected ?? []} onRetry={onRetry} onDiscard={onDiscard} />
      <footer className="footer">
        {keys.map(([key, action]) => (
          <span key={key}>
            <kbd>{key}</kbd> {action}
          </span>
        ))}
        <span className="sync" role="status" title={state}>
          {state}
        </span>
      </footer>
    </div>
  );
}
