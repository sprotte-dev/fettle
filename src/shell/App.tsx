import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { listProjects, listStates, type Issue, type ListId } from "../backend";
import { BoardPage } from "../board/BoardPage";
import { Create, type Start } from "../create/Create";
import { NewIssueContext, NewIssueStore } from "../create/newIssue";
import { IssuePanel } from "../issue/IssuePanel";
import { ListPage } from "../lists/ListPage";
import { useRank } from "../lists/useArrangement";
import {
  ACTION_IDS,
  ACTIONS,
  Actions,
  ActionsContext,
  goTo,
  type ActionId,
  type Field,
} from "../shared/actions";
import { Drafts, DraftsContext, useDraftSaving } from "../shared/drafts";
import { useMouseMark } from "../shared/hover";
import { Menu } from "../shared/Menu";
import { FieldPicker } from "../shared/pickers";
import type { Anchor } from "../shared/Popover";
import { listKey, Memory, MemoryContext, useChanged, useSaved } from "../shared/saved";
import { Tooltip } from "../shared/Tooltip";
import { Footer } from "./Footer";
import { ProjectPicker } from "./ProjectPicker";
import { SearchDialog } from "./SearchDialog";
import { isKnown, Sidebar, titleOf } from "./Sidebar";
import { useKeyboard } from "./useKeyboard";
import { useSync } from "./useSync";
import "./App.css";

/** What the window shows. */
interface Route {
  /** A list or a board. */
  list: ListId;
  /** The open issue next to it. */
  issueId?: string;
}

/** Below this width, the open issue covers everything. `App.css` has the same number. */
const narrow = () => matchMedia("(max-width: 760px)");

const NOTICE_TIME = 4000;

const LIST_HINTS: ActionId[] = ["open", "status", "assignee", "filter"];
const BOARD_HINTS: ActionId[] = ["open", "cardRight", "status", "filter"];
const ISSUE_HINTS: ActionId[] = ["status", "assignee", "comment", "close"];

export function App() {
  const [memory] = useState(() => new Memory());
  const [drafts] = useState(() => new Drafts());
  const [newIssue] = useState(() => new NewIssueStore());
  const [unsaved] = useState(() => ({
    flush: () => Promise.all([drafts.flush(), newIssue.flush()]),
  }));
  useDraftSaving(unsaved);
  return (
    <MemoryContext value={memory}>
      <DraftsContext value={drafts}>
        <NewIssueContext value={newIssue}>
          <Window memory={memory} />
        </NewIssueContext>
      </DraftsContext>
    </MemoryContext>
  );
}

function Window({ memory }: { memory: Memory }) {
  const [route, setRoute] = useState<Route>({ list: { kind: "mine" } });
  /** What the list or the search knew about the open issue. */
  const [known, setKnown] = useState<Issue>();
  const [dialog, setDialog] = useState<"search" | "projects">();
  const [creating, setCreating] = useState<Start>();
  /** Both keep their issue even if a sync moves the selection meanwhile. */
  const [picker, setPicker] = useState<{ field: Field; issue: Issue; anchor?: Anchor }>();
  const [menu, setMenu] = useState<{ issue: Issue; anchor: Anchor }>();
  const isNarrow = useSyncExternalStore(onWidthChange, () => narrow().matches);
  const [sidebar, setSidebar] = useState({ isShown: true, isShownNarrow: false });
  const [notice, setNotice] = useState<{ text: string }>();
  const { isListening, sync, changes } = useSync();
  useChanged((changed) => memory.outdate(changed));
  useMouseMark();

  const [actions] = useState(() => {
    const hideOverlay = () => setSidebar((current) => ({ ...current, isShownNarrow: false }));
    const actions: Actions = new Actions({
      showList(list) {
        setRoute({ list });
        hideOverlay();
      },
      open(issue, takesFocus) {
        flushSync(() => {
          setKnown(issue);
          setRoute(({ list }) => ({ list, issueId: issue.id }));
          hideOverlay();
        });
        if (takesFocus || narrow().matches) actions.parts.panel?.focus();
      },
      closeIssue: () => setRoute(({ list }) => ({ list })),
      pick: (field, issue, anchor = findField(issue, field)) => setPicker({ field, issue, anchor }),
      create: (parent) => setCreating({ parent }),
      showMenu: (issue, anchor) => setMenu({ issue, anchor }),
      tell: (work, done) =>
        work.then(
          () => done !== undefined && setNotice({ text: done }),
          (error) => setNotice({ text: String(error) }),
        ),
      toggleSearch: () => setDialog((open) => (open === "search" ? undefined : "search")),
      toggleProjects: () => setDialog((open) => (open === "projects" ? undefined : "projects")),
      toggleSidebar: () =>
        setSidebar(({ isShown, isShownNarrow }) =>
          narrow().matches
            ? { isShown, isShownNarrow: !isShownNarrow }
            : { isShown: !isShown, isShownNarrow },
        ),
    });
    return actions;
  });
  useKeyboard(actions, dialog);

  const { value: allProjects } = useSaved({
    key: "projects",
    read: listProjects,
    isAffected: (changed) => changed.projects ?? false,
  });
  const { value: states } = useSaved({
    key: "states",
    read: listStates,
    isAffected: (changed) => changed.lists.length > 0,
  });
  const rank = useRank();
  const projects = useMemo(
    () => (allProjects ?? []).filter(({ isChosen }) => isChosen),
    [allProjects],
  );
  const searchable = useMemo(
    () => [
      ...ACTION_IDS.map((id) => ACTIONS[id]),
      ...projects.flatMap(({ id, name, boards }) => [
        goTo(name, { kind: "project", id }),
        ...boards.map((board) => goTo(board.name, { kind: "board", id: board.id })),
      ]),
    ],
    [projects],
  );

  // The user or Jira can remove the project on the screen.
  if (allProjects && !isKnown(route.list, projects)) setRoute({ list: { kind: "mine" } });

  useEffect(() => {
    const timer = setTimeout(() => setNotice(undefined), NOTICE_TIME);
    return () => clearTimeout(timer);
  }, [notice]);

  // A narrow window starts without the sidebar every time.
  useEffect(() => setSidebar((current) => ({ ...current, isShownNarrow: false })), [isNarrow]);

  // What had the focus before the dialog can be gone, like the page of a removed project.
  useEffect(() => {
    if (!dialog && document.activeElement === document.body) actions.parts.view?.focus?.();
  }, [dialog, actions]);

  if (!isListening || !rank) return null;

  const { list, issueId } = route;
  const title = titleOf(list, projects);
  const isCovered = isNarrow && issueId !== undefined;
  const isSidebarShown = isNarrow ? sidebar.isShownNarrow : sidebar.isShown;
  return (
    <ActionsContext value={actions}>
      <div className={isSidebarShown && !isNarrow ? "app with-sidebar" : "app"}>
        {isSidebarShown && (
          <Sidebar
            current={list}
            projects={projects}
            states={states}
            sync={sync}
            isOverlay={isNarrow}
          />
        )}
        {/* It stays mounted behind an open issue, so going back is instant. */}
        <main className="page" inert={isCovered}>
          {list.kind === "board" ? (
            <BoardPage
              key={listKey(list)}
              boardId={list.id}
              title={title}
              openId={issueId}
              marked={menu?.issue}
              sync={sync}
            />
          ) : (
            <ListPage
              key={listKey(list)}
              list={list}
              title={title}
              rank={rank}
              openId={issueId}
              marked={menu?.issue}
              sync={sync}
            />
          )}
        </main>
        {issueId !== undefined && (
          <IssuePanel id={issueId} known={known} back={isNarrow ? title : undefined} />
        )}
        <Footer
          notice={notice?.text}
          hints={
            issueId !== undefined ? ISSUE_HINTS : list.kind === "board" ? BOARD_HINTS : LIST_HINTS
          }
          sync={sync}
          changes={changes}
        />
      </div>

      {picker && (
        <FieldPicker
          {...picker}
          // It can take a while to close, and another one may be open by then.
          onClose={() => setPicker((current) => (current === picker ? undefined : current))}
        />
      )}
      {menu && <Menu {...menu} onClose={() => setMenu(undefined)} />}
      {dialog === "search" && (
        <SearchDialog
          actions={searchable}
          projects={allProjects}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog === "projects" && (
        <ProjectPicker projects={allProjects} sync={sync} onClose={() => setDialog(undefined)} />
      )}
      <Create
        start={creating}
        projects={projects}
        current={projects.find(({ id, boards }) =>
          list.kind === "project"
            ? id === list.id
            : list.kind === "board" && boards.some((board) => board.id === list.id),
        )}
        onClose={() => setCreating(undefined)}
      />
      <Tooltip />
    </ActionsContext>
  );
}

function onWidthChange(handle: () => void) {
  const query = narrow();
  query.addEventListener("change", handle);
  return () => query.removeEventListener("change", handle);
}

/** Where the window shows a field of the issue. The open issue comes before its row or card. */
function findField(issue: Issue, field: Field) {
  const places = [...document.querySelectorAll(`[data-issue="${CSS.escape(issue.id)}"]`)].reverse();
  const isVisible = (element: Element) => element.getClientRects().length > 0;
  const fields = places.flatMap((place) => [...place.querySelectorAll(`[data-field="${field}"]`)]);
  return fields.find(isVisible) ?? places.find(isVisible);
}
