import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  listFields,
  listFilters,
  listProjects,
  listSavedFilters,
  listStates,
  logOut,
  onNotification,
  onSettings,
  readInbox,
  readIssue,
  saveDashboards,
  saveStatusOrder,
  showLists,
  takeClick,
  type Dashboard,
  type Issue,
  type KnownStatus,
  type ListField,
  type NewVersion,
  type Session,
} from "../backend";
import { BoardPage } from "../board/BoardPage";
import { Create, type Start } from "../create/Create";
import { DashboardDialog, type DashboardTask } from "../dashboards/DashboardDialogs";
import { DashboardPage } from "../dashboards/DashboardPage";
import { removeTile } from "../dashboards/layout";
import { findSource, type Sources } from "../dashboards/sources";
import { useDashboards } from "../dashboards/useDashboards";
import { NewIssueContext, NewIssueStore } from "../create/newIssue";
import { InboxPage } from "../inbox/InboxPage";
import { isUnread } from "../inbox/news";
import { useDropGuard } from "../issue/incomingFiles";
import { loadEditor } from "../editor/Editor";
import { IssuePanel } from "../issue/IssuePanel";
import { Uploads, UploadsContext } from "../issue/uploads";
import { ArrangedPage } from "../lists/ArrangedPage";
import { titleOf } from "../lists/names";
import { StatusOrderDialog } from "../lists/StatusOrderDialog";
import { useRank } from "../lists/useArrangement";
import { useStatusOrder } from "../lists/useStatusOrder";
import { LoginDialog, LoginPage, unsentText } from "../setup/LoginForm";
import { Settings } from "../setup/Settings";
import { UpdateDialog } from "../setup/UpdateDialog";
import { Updates, UpdatesContext, useUpdates } from "../setup/updates";
import { needsLogin, useSession } from "../setup/useSession";
import {
  ACTION_IDS,
  ACTIONS,
  Actions,
  ActionsContext,
  goTo,
  goToDashboard,
  goToFilter,
  type ActionId,
  type Shell,
  type Ways,
} from "../shared/actions";
import { Confirm } from "../shared/Confirm";
import {
  Drafts,
  DraftsContext,
  statusForm,
  UnfinishedContext,
  useDraftSaving,
  type Unfinished,
} from "../shared/drafts";
import { NO_FILTER } from "../shared/filter";
import { useMouseMark } from "../shared/hover";
import { ListFieldsContext } from "../shared/listFields";
import { TEXT_FIELDS } from "../shared/keys";
import { Menu, MenuItems } from "../shared/Menu";
import { Message, Page } from "../shared/Page";
import { FieldPicker, type Picked } from "../shared/FieldPicker";
import { isDialogOpen, type Anchor } from "../shared/Popover";
import {
  announceLocal,
  listKey,
  Memory,
  MemoryContext,
  useChanged,
  useEdited,
  useSaved,
  useUnchanged,
} from "../shared/saved";
import { Saver } from "../shared/saver";
import { Tooltip } from "../shared/Tooltip";
import { pageKey } from "../shared/useFilter";
import { FilterDialog, type FilterTask } from "./FilterDialogs";
import { FirstProjects } from "./FirstProjects";
import { Footer } from "./Footer";
import { JiraFilterPicker } from "./JiraFilterPicker";
import { ListFieldsPicker, withDistinctNames } from "./ListFieldsPicker";
import { ProjectPicker } from "./ProjectPicker";
import { SearchDialog } from "./SearchDialog";
import {
  besideList,
  clean,
  go,
  goBack,
  goForward,
  openIssue,
  replace,
  startAt,
  withoutIssue,
  type History,
  type Route,
} from "./history";
import { Shortcuts } from "./Shortcuts";
import { Sidebar, type Place } from "./Sidebar";
import { useKeyboard } from "./useKeyboard";
import { useSync } from "./useSync";
import "./App.css";

type Dialog =
  | "search"
  | "firstProjects"
  | "projects"
  | "jiraFilters"
  | "shortcuts"
  | "settings"
  | "login"
  | "logOut"
  /** The one that the user decides about, even when Fettle finds another one meanwhile. */
  | NewVersion;

/** Below this width, an open issue always covers the list. `App.css` has the same number. */
const narrow = () => matchMedia("(max-width: 760px)");

const MINE: Place = { kind: "mine" };
/** Where the dashboard is saved that Fettle starts with. Empty for "My issues". */
const START = "start";

const NOTICE_TIME = 4000;
/** By then, the first list is on the screen. */
const EDITOR_DELAY = 500;

const LIST_HINTS: ActionId[] = ["open", "status", "assignee", "filter"];
const PROJECT_HINTS: ActionId[] = ["open", "status", "filter", "switchLayout"];
const BOARD_HINTS: ActionId[] = ["open", "cardRight", "status", "filter"];
const INBOX_HINTS: ActionId[] = ["open", "preview", "read", "readAll"];
const DASHBOARD_HINTS: ActionId[] = ["open", "status", "columnRight", "tileMenu", "addToDashboard"];
const ISSUE_HINTS: ActionId[] = ["status", "assignee", "comment", "fullView", "close"];
const NARROW_HINTS = ISSUE_HINTS.filter((id) => id !== "fullView");

function hintsFor({ kind }: Place) {
  if (kind === "dashboard") return DASHBOARD_HINTS;
  if (kind === "board") return BOARD_HINTS;
  if (kind === "inbox") return INBOX_HINTS;
  return kind === "project" ? PROJECT_HINTS : LIST_HINTS;
}

export function App() {
  const [updates] = useState(() => new Updates());
  useEffect(() => updates.start(), [updates]);
  return (
    <UpdatesContext value={updates}>
      <SessionWindow />
    </UpdatesContext>
  );
}

function SessionWindow() {
  const session = useSession();
  const [initial, setInitial] = useState<Session>();
  if (!session) return null;
  if (!initial) setInitial(session);
  const { account, login } = session;
  if (account === null) {
    // The Keychain may be asking the user for permission.
    if (login === "unknown") return null;
    if (needsLogin(session)) return <LoginPage session={session} />;
  }
  // Nothing on the screen or in memory may get from one account to another.
  return (
    <AccountWindow
      key={account}
      account={account ?? ""}
      session={session}
      isNew={initial !== undefined && account !== initial.account}
    />
  );
}

interface AccountProps {
  account: string;
  session: Session;
  /** Whether the user has just logged in with it. */
  isNew: boolean;
}

function AccountWindow({ account, session, isNew }: AccountProps) {
  const [memory] = useState(() => new Memory(account));
  const [drafts] = useState(() => new Drafts(account));
  const [newIssue] = useState(() => new NewIssueStore());
  const [uploads] = useState(() => new Uploads(account));
  const [savers] = useState((): Savers => ({
    dashboards: new Saver("The dashboards", (dashboards) => saveDashboards(account, dashboards)),
    statusOrder: new Saver("The order of the statuses", (order) => saveStatusOrder(account, order)),
  }));
  const [unfinished] = useState<Unfinished>(() => {
    const parts = [drafts, newIssue, savers.dashboards, savers.statusOrder];
    return {
      flush: () => Promise.all(parts.map((part) => part.flush())),
      flushAll: () => Promise.all([...parts, uploads].map((part) => part.flushAll())),
    };
  });
  useDraftSaving(unfinished);
  useEdited((issueId, edit) => {
    if (edit.field === "status") drafts.forget(issueId, statusForm(edit.value.id));
  });
  useDropGuard();
  useEffect(() => {
    const timer = setTimeout(loadEditor, EDITOR_DELAY);
    return () => clearTimeout(timer);
  }, []);
  return (
    <MemoryContext value={memory}>
      <DraftsContext value={drafts}>
        <NewIssueContext value={newIssue}>
          <UploadsContext value={uploads}>
            <UnfinishedContext value={unfinished}>
              <Window {...{ savers, session, isNew }} />
            </UnfinishedContext>
          </UploadsContext>
        </NewIssueContext>
      </DraftsContext>
    </MemoryContext>
  );
}

interface Savers {
  dashboards: Saver<Dashboard[]>;
  statusOrder: Saver<KnownStatus[]>;
}

interface Props extends Omit<AccountProps, "account"> {
  savers: Savers;
}

function Window({ savers, session, isNew }: Props) {
  const memory = use(MemoryContext);
  const unfinished = use(UnfinishedContext);
  const [startId, setStartId] = useState(() => memory.stored(START) || undefined);
  const [history, setHistory] = useState(() =>
    startAt({ place: startId === undefined ? MINE : { kind: "dashboard", id: startId } }),
  );
  const [dialog, setDialog] = useState<Dialog>();
  const [filterTask, setFilterTask] = useState<FilterTask>();
  const [dashboardTask, setDashboardTask] = useState<DashboardTask>();
  const [dashboardMenu, setDashboardMenu] = useState<{ dashboard: Dashboard; anchor: Anchor }>();
  const [statusDialog, setStatusDialog] = useState<{ anchor?: Anchor }>();
  const [fieldDialog, setFieldDialog] = useState<{ anchor?: Anchor }>();
  const [creating, setCreating] = useState<Start>();
  /** Both keep their issue even if a sync moves the selection meanwhile. */
  const [picker, setPicker] = useState<Picked>();
  const [menu, setMenu] = useState<{ issue: Issue; anchor: Anchor }>();
  const isNarrow = useSyncExternalStore(onWidthChange, () => narrow().matches);
  const [sidebar, setSidebar] = useState({ isShown: true, isShownNarrow: false });
  const [notice, setNotice] = useState<{ text: string }>();
  const { isListening, listenError, retry, sync, changes } = useSync();
  const { found: newVersion } = useUpdates();
  useChanged((changed) => memory.outdate(changed));
  useMouseMark();

  function saveStart(id: string | undefined) {
    memory.store(START, id ?? "");
    setStartId(id);
  }

  const [actions] = useState(() => {
    const openFilter = (task: FilterTask) => setFilterTask((current) => current ?? task);
    const hideOverlay = () => setSidebar((current) => ({ ...current, isShownNarrow: false }));
    const toggle = (dialog: Dialog) =>
      setDialog((open) => (open === dialog ? undefined : dialog));
    /** Every visit to a saved filter gets another number. */
    let visit = 0;
    const visitPlace = (route: Route) => {
      setHistory((history) => go(history, route));
      hideOverlay();
    };
    const change = (change: (route: Route) => Route) =>
      setHistory((history) => replace(history, change(history.route)));
    function show(issue: Issue, takesFocus: boolean, commentId?: string, isFull?: boolean) {
      flushSync(() => {
        // Without the focus, the user is still moving through the list.
        const options = { commentId, isFull, isPassing: !takesFocus };
        setHistory((history) => openIssue(history, issue, options));
        hideOverlay();
      });
      const { panel } = actions.parts;
      if (takesFocus || panel?.coversView) panel?.focus();
    }
    const actions: Actions = new Actions({
      showList: (list) => visitPlace({ place: list }),
      showFilter({ id, view }) {
        memory.places.delete(`filter:${pageKey(view.list, id)}`);
        visitPlace({ place: view.list, filterId: id, visit: ++visit });
      },
      open: (issue, takesFocus, commentId) => show(issue, takesFocus, commentId),
      openFull(issue, commentId) {
        const { panel } = actions.parts;
        const expand = () => show(issue, true, commentId, true);
        if (panel?.issue?.id === issue.id) panel.keepPlace(expand);
        else expand();
      },
      leaveFull() {
        const { panel } = actions.parts;
        panel?.keepPlace(() => flushSync(() => change(besideList)));
        // The button that was clicked can have it.
        panel?.focus();
      },
      isNarrow: () => narrow().matches,
      closeIssue: () => setHistory((history) => go(history, withoutIssue(history.route))),
      leaveGoneIssue: () =>
        setHistory((history) => {
          const id = history.route.issue?.id;
          return clean(history, (route) => (route.issue?.id === id ? withoutIssue(route) : route));
        }),
      pick(field, issue, anchor) {
        if (typeof field === "object" && field.type === "longText") {
          return actions.parts.panel?.editField?.(field.id);
        }
        setPicker({ field, issue, anchor: anchor ?? findField(issue, field) });
      },
      create: (parent) => setCreating({ parent }),
      showMenu: (issue, anchor) => setMenu({ issue, anchor }),
      tell: (work, done) =>
        work.then(
          () => done !== undefined && setNotice({ text: done }),
          (error) => setNotice({ text: String(error) }),
        ),
      saveFilter: (view, current) => openFilter({ kind: "save", view, current }),
      renameFilter: (filter) => openFilter({ kind: "rename", filter }),
      deleteFilter: (filter) => openFilter({ kind: "delete", filter }),
      showDashboard: (id) => visitPlace({ place: { kind: "dashboard", id } }),
      createDashboard: () => setDashboardTask({ kind: "create" }),
      renameDashboard: (dashboard) => setDashboardTask({ kind: "rename", dashboard }),
      deleteDashboard: (dashboard) => setDashboardTask({ kind: "delete", dashboard }),
      startWith(dashboard) {
        saveStart(dashboard?.id);
        setNotice({ text: `Fettle now starts with ${dashboard?.name ?? "My issues"}` });
      },
      showDashboardMenu: (dashboard, anchor) => setDashboardMenu({ dashboard, anchor }),
      addToDashboard: (source, hasUnsaved) =>
        setDashboardTask({ kind: "add", source, hasUnsaved }),
      arrangeStatuses: (anchor) => setStatusDialog({ anchor }),
      chooseFields: (anchor) => setFieldDialog({ anchor }),
      toggleSearch: () => toggle("search"),
      toggleProjects: () => toggle("projects"),
      toggleJiraFilters: () => toggle("jiraFilters"),
      toggleShortcuts: () => toggle("shortcuts"),
      // The menu of the app and the window can both react to the same key.
      openSettings: () => setDialog("settings"),
      toggleSidebar() {
        const { panel } = actions.parts;
        const toggle = () =>
          flushSync(() =>
            setSidebar(({ isShown, isShownNarrow }) =>
              narrow().matches
                ? { isShown, isShownNarrow: !isShownNarrow }
                : { isShown: !isShown, isShownNarrow },
            ),
          );
        if (panel) panel.keepPlace(toggle);
        else toggle();
      },
    });
    return actions;
  });
  const hasPast = history.past.length > 0;
  const hasFuture = history.future.length > 0;
  const ways = useMemo((): Ways => {
    /** The focus follows, as after a click on a link. */
    const move = (step: (history: History) => History) => () => {
      flushSync(() => {
        setHistory(step);
        setSidebar((current) => ({ ...current, isShownNarrow: false }));
      });
      actions.parts.panel?.focus();
    };
    return {
      back: hasPast ? move(goBack) : undefined,
      forward: hasFuture ? move(goForward) : undefined,
    };
  }, [actions, hasPast, hasFuture]);
  useLayoutEffect(() => actions.provide("ways", ways), [actions, ways]);
  useKeyboard(actions, typeof dialog === "string" ? dialog : undefined);
  useSettingsMenu(actions);
  useNotifications(actions, memory.account);

  const { value: allProjects, error: databaseError } = useSaved({
    key: "projects",
    read: listProjects,
    isAffected: (changed) => changed.projects,
  });
  const { value: allJiraFilters } = useSaved({
    key: "filters",
    read: listFilters,
    isAffected: (changed) => changed.projects,
  });
  const siteFields = useSaved({
    key: "listFields",
    read: listFields,
    isAffected: (changed) => changed.projects,
  });
  const { value: allFilters } = useSaved({
    key: "savedFilters",
    read: () => readSavedFilters(memory),
    isAffected: ({ local }) => local === "savedFilters",
  });
  const { value: states } = useSaved({
    key: "states",
    read: listStates,
    isAffected: (changed) => changed.lists.length > 0,
  });
  const inbox = useSaved({
    key: "inbox",
    read: readInbox,
    isAffected: (changed) => changed.lists.some(({ kind }) => kind === "inbox"),
  });
  const {
    dashboards,
    error: dashboardsError,
    change: changeDashboards,
    changeOne: changeDashboard,
  } = useDashboards(savers.dashboards, actions.shell.tell);
  if (dashboardTask && !dashboards && dashboardsError !== undefined) {
    setDashboardTask(undefined);
    setNotice({ text: `The dashboards could not be loaded: ${dashboardsError}` });
  }
  const statusOrder = useStatusOrder(savers.statusOrder, actions.shell.tell);
  const rank = useRank(statusOrder.order);
  // Missing while they are read. Rows without them would change right after.
  const readFields = siteFields.value ?? (siteFields.error === undefined ? undefined : []);
  const chosenFields = readFields?.filter(({ isChosen }) => isChosen);
  const fields = useUnchanged(chosenFields && withDistinctNames(chosenFields, allProjects));
  const projects = useMemo(
    () => (allProjects ?? []).filter(({ isChosen }) => isChosen),
    [allProjects],
  );
  const jiraFilters = useMemo(
    () => (allJiraFilters ?? []).filter(({ isChosen }) => isChosen),
    [allJiraFilters],
  );
  // Those of a removed project come back together with it.
  const filters = useMemo(
    () =>
      (allFilters ?? []).filter(({ view }) => titleOf(view.list, projects, jiraFilters) !== undefined),
    [allFilters, projects, jiraFilters],
  );
  const searchable = useMemo(
    () => [
      ...ACTION_IDS.map((id) => ACTIONS[id]),
      ...projects.flatMap(({ id, name, boards }) => [
        goTo(name, { kind: "project", id }),
        ...boards.map((board) => goTo(board.name, { kind: "board", id: board.id })),
      ]),
      ...jiraFilters.map(({ id, name }) => goTo(name, { kind: "filter", id })),
      ...filters.map(goToFilter),
      ...(dashboards ?? []).map(goToDashboard),
    ],
    [projects, jiraFilters, filters, dashboards],
  );
  const sources: Sources = { projects, jiraFilters, filters };
  /** Also what the user has removed from the sidebar. Missing while anything is read. */
  const knownSources: Sources | undefined = allProjects &&
    allJiraFilters &&
    allFilters && { projects: allProjects, jiraFilters: allJiraFilters, filters: allFilters };

  /** The user or Jira can remove what is on the screen or on the way back. */
  function settle(route: Route): Route {
    const { place, filterId } = route;
    if (place.kind === "dashboard") {
      const isGone = dashboards && !dashboards.some(({ id }) => id === place.id);
      return isGone ? { ...route, place: MINE } : route;
    }
    if (allProjects && allJiraFilters && titleOf(place, projects, jiraFilters) === undefined) {
      return { place: MINE };
    }
    const isGone = allFilters && filterId !== undefined && !filters.some(({ id }) => id === filterId);
    return isGone ? { ...route, filterId: undefined } : route;
  }
  const settled = clean(history, settle);
  if (settled !== history) setHistory(settled);

  const { route } = history;
  const { place, issue: open, filterId } = route;
  const filter = filters.find(({ id }) => id === filterId);
  const dashboard =
    place.kind === "dashboard" ? dashboards?.find(({ id }) => id === place.id) : undefined;
  const placeName =
    place.kind === "dashboard" ? dashboard?.name : titleOf(place, projects, jiraFilters);

  const shown =
    place.kind === "dashboard"
      ? (dashboard?.columns.flat() ?? []).flatMap(
          ({ source }) => findSource(source, sources)?.list ?? [],
        )
      : [place];
  const visible = new Map(shown.map((list) => [listKey(list), list]));
  const showVisible = useEffectEvent(() => {
    showLists([...visible.values()]);
  });
  // Another order is no reason to tell the sync.
  const visibleKeys = [...visible.keys()].sort().join(" ");
  useEffect(() => showVisible(), [visibleKeys]);

  const mustLogIn = needsLogin(session);
  const askForLogin = useEffectEvent(() => {
    const isWriting = document.activeElement?.matches(TEXT_FIELDS);
    // The footer offers it as well.
    if (!isWriting && !isDialogOpen()) setDialog("login");
  });
  useEffect(() => {
    if (mustLogIn && isListening) askForLogin();
  }, [mustLogIn, isListening]);

  useEffect(() => {
    if (!isNew) return;
    listProjects().then(
      (projects) => {
        // Whoever returns to an account has chosen them before.
        if (projects.some(({ isChosen }) => isChosen)) return;
        setDialog((open) => open ?? "firstProjects");
      },
      // The list says why the database cannot be read.
      () => {},
    );
  }, [isNew]);

  useEffect(() => {
    const timer = setTimeout(() => setNotice(undefined), NOTICE_TIME);
    return () => clearTimeout(timer);
  }, [notice]);

  // A narrow window starts without the sidebar every time.
  useEffect(() => setSidebar((current) => ({ ...current, isShownNarrow: false })), [isNarrow]);

  // What had the focus before the dialog can be gone, like the page of a removed project.
  useEffect(() => {
    if (dialog || filterTask || dashboardTask || statusDialog || fieldDialog) return;
    if (document.activeElement === document.body) actions.parts.view?.focus?.();
  }, [dialog, filterTask, dashboardTask, statusDialog, fieldDialog, actions]);

  if (listenError !== undefined) {
    return (
      <main className="login-page">
        <div className="drag-region" data-tauri-drag-region />
        <div className="message" role="alert">
          <h2>Fettle could not listen for sync updates</h2>
          <p>{listenError}</p>
          <button type="button" onClick={retry}>
            Try again
          </button>
        </div>
      </main>
    );
  }
  if (!isListening || !rank || !fields) return null;

  const title = placeName ?? "";
  const isCovered = open !== undefined && (isNarrow || open.isFull === true);
  const shared = { title, openId: open?.id, isCovered, marked: menu?.issue, sync };

  function page() {
    if (place.kind === "dashboard") {
      if (dashboard && knownSources && rank) {
        return (
          <DashboardPage
            {...shared}
            key={dashboard.id}
            dashboard={dashboard}
            isStart={dashboard.id === startId}
            sources={sources}
            knownSources={knownSources}
            rank={rank}
            onChange={(columns) =>
              changeDashboard(dashboard.id, (dashboard) => ({ ...dashboard, columns }))
            }
          />
        );
      }
      const error = dashboardsError ?? databaseError;
      return (
        <Page title={title}>
          {error !== undefined && (
            <Message title="The dashboard could not be loaded" text={error} />
          )}
        </Page>
      );
    }
    if (place.kind === "inbox") {
      return (
        <InboxPage
          {...shared}
          items={inbox.value}
          error={inbox.error}
          state={states?.find(([{ kind }]) => kind === "inbox")?.[1]}
        />
      );
    }
    // Another list or filter needs another page.
    const key = `${pageKey(place, filterId)} ${route.visit}`;
    const list = { ...shared, list: place, savedFilter: filter, rank: rank! };
    return place.kind === "board" ? (
      <BoardPage {...list} key={key} />
    ) : (
      <ArrangedPage
        {...list}
        key={key}
        statusOrder={statusOrder.own}
        isWithoutProjects={allProjects !== undefined && projects.length === 0}
      />
    );
  }

  const closeDialog = () => setDialog(undefined);
  const isSidebarShown = isNarrow ? sidebar.isShownNarrow : sidebar.isShown;
  return (
    <Contexts actions={actions} fields={fields}>
      <div
        className={isSidebarShown && !isNarrow ? "app with-sidebar" : "app"}
        data-covered={isCovered || undefined}
      >
        {isSidebarShown && (
          <Sidebar
            current={place}
            currentFilter={filter}
            projects={projects}
            filters={filters}
            dashboards={dashboards ?? []}
            jiraFilters={jiraFilters}
            states={states}
            unread={inbox.value?.filter(isUnread).length ?? 0}
            sync={sync}
            newVersion={newVersion?.version}
            onUpdate={() => setDialog(newVersion)}
            isOverlay={isNarrow}
            ways={ways}
          />
        )}
        {/* It stays mounted behind an open issue, so going back is instant. */}
        <main className="page" inert={isCovered}>
          {page()}
        </main>
        {open && (
          <IssuePanel
            {...open}
            inboxItem={inbox.value?.find(({ issue }) => issue.id === open.id)}
            back={isCovered ? (filter?.name ?? title) : undefined}
            isFull={isCovered && !isNarrow}
          />
        )}
        <Footer
          notice={notice?.text}
          hints={!open ? hintsFor(place) : isNarrow ? NARROW_HINTS : ISSUE_HINTS}
          sync={sync}
          changes={changes}
          onLogin={mustLogIn ? () => setDialog("login") : undefined}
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
        <SearchDialog actions={searchable} projects={allProjects} onClose={closeDialog} />
      )}
      {dialog === "firstProjects" && (
        <FirstProjects projects={allProjects} sync={sync} onClose={closeDialog} />
      )}
      {dialog === "shortcuts" && <Shortcuts onClose={closeDialog} />}
      {dialog === "projects" && (
        <ProjectPicker projects={allProjects} sync={sync} onClose={closeDialog} />
      )}
      {dialog === "jiraFilters" && (
        <JiraFilterPicker filters={allJiraFilters} sync={sync} onClose={closeDialog} />
      )}
      {dialog === "settings" && (
        <Settings
          session={session}
          sync={sync}
          projects={projects.length}
          jiraFilters={jiraFilters.length}
          onLogin={() => setDialog("login")}
          onLogOut={() => setDialog("logOut")}
          onProjects={() => setDialog("projects")}
          onJiraFilters={() => setDialog("jiraFilters")}
          onFields={() => {
            closeDialog();
            actions.shell.chooseFields();
          }}
          onUpdate={() => setDialog(newVersion)}
          onClose={closeDialog}
        />
      )}
      {typeof dialog === "object" && <UpdateDialog found={dialog} onClose={closeDialog} />}
      {dialog === "login" && <LoginDialog session={session} onClose={closeDialog} />}
      {dialog === "logOut" && (
        <Confirm
          title="Log out?"
          text={logOutText((changes?.waiting ?? 0) + (changes?.rejected.length ?? 0))}
          action="Log out"
          onConfirm={async () => {
            await unfinished.flushAll();
            await logOut();
            await announceLocal("session");
          }}
          onClose={closeDialog}
        />
      )}
      {filterTask && (
        <FilterDialog
          task={filterTask}
          filters={filters}
          // An updated one is on the screen already.
          onSaved={(saved) => saved.id !== filterId && actions.shell.showFilter(saved)}
          onDeleted={({ id }) => {
            setHistory((history) =>
              history.route.filterId === id
                ? replace(history, { ...history.route, filterId: undefined })
                : history,
            );
            changeDashboards((dashboards) =>
              dashboards.map((dashboard) => ({
                ...dashboard,
                columns: removeTile(dashboard.columns, { kind: "saved", id }),
              })),
            );
          }}
          onClose={() => setFilterTask(undefined)}
        />
      )}
      {dashboardMenu && (
        <MenuItems
          name={dashboardMenu.dashboard.name}
          items={itemsFor(dashboardMenu.dashboard, startId, actions.shell)}
          anchor={dashboardMenu.anchor}
          onClose={() => setDashboardMenu(undefined)}
        />
      )}
      {dashboardTask && dashboards && (
        <DashboardDialog
          key={dashboardTask.kind}
          task={dashboardTask}
          title={filter?.name ?? title}
          dashboards={dashboards}
          onChange={changeDashboards}
          onChangeOne={changeDashboard}
          onCreate={(source) => setDashboardTask({ kind: "create", source })}
          onCreated={actions.shell.showDashboard}
          onDeleted={(id) => id === startId && saveStart(undefined)}
          onTell={(text) => setNotice({ text })}
          onClose={() => setDashboardTask(undefined)}
        />
      )}
      {fieldDialog && (
        <ListFieldsPicker
          {...fieldDialog}
          fields={siteFields.value}
          loadError={siteFields.error}
          projects={allProjects}
          sync={sync}
          onClose={() => setFieldDialog(undefined)}
        />
      )}
      {statusDialog && statusOrder.order && (
        <StatusOrderDialog
          {...statusDialog}
          order={statusOrder.order}
          isOwn={statusOrder.own !== undefined}
          error={statusOrder.error}
          onChange={statusOrder.change}
          onClose={() => setStatusDialog(undefined)}
        />
      )}
      <Create
        start={creating}
        projects={projects}
        current={projects.find(({ id, boards }) =>
          place.kind === "project"
            ? id === place.id
            : place.kind === "board" && boards.some((board) => board.id === place.id),
        )}
        onClose={() => setCreating(undefined)}
      />
      <Tooltip />
    </Contexts>
  );
}

interface ContextProps {
  actions: Actions;
  fields: ListField[];
  children: ReactNode;
}

const Contexts = ({ actions, fields, children }: ContextProps) => (
  <ActionsContext value={actions}>
    <ListFieldsContext value={fields}>{children}</ListFieldsContext>
  </ActionsContext>
);

/** The right-click menu of a dashboard. */
const itemsFor = (dashboard: Dashboard, startId: string | undefined, shell: Shell) => [
  dashboard.id === startId
    ? { name: ACTIONS.startWithMine.name, run: () => shell.startWith(undefined) }
    : { name: ACTIONS.startHere.name, run: () => shell.startWith(dashboard) },
  { name: "Rename", run: () => shell.renameDashboard(dashboard) },
  { name: "Delete", run: () => shell.deleteDashboard(dashboard) },
];

function useSettingsMenu(actions: Actions) {
  useEffect(() => {
    const listening = onSettings(() => {
      if (!isDialogOpen()) actions.run("settings");
    });
    return () => {
      listening.then((stop) => stop());
    };
  }, [actions]);
}

/** Shows what the user has clicked in a notification, which can also have started Fettle. */
function useNotifications({ shell }: Actions, account: string) {
  useEffect(() => {
    let active = true;
    async function open() {
      const click = await takeClick();
      if (!active || click?.account !== account) return;
      if (click.issueId === null) return shell.showList({ kind: "inbox" });
      const issue = await readIssue(click.issueId);
      if (active && issue) shell.open(issue, true, click.commentId);
    }
    const check = () => {
      if (active) shell.tell(open());
    };
    const listening = onNotification(check);
    listening.then(check, (error) => shell.tell(Promise.reject(error)));
    return () => {
      active = false;
      listening.then((stop) => stop()).catch(() => {});
    };
  }, [shell, account]);
}

async function readSavedFilters({ names }: Memory) {
  const filters = await listSavedFilters();
  for (const { view } of filters) {
    for (const [key, name] of Object.entries(view.names)) {
      if (!names.has(key)) names.set(key, name);
    }
  }
  // A newer version can filter by more than the one that has saved them.
  return filters.map((filter) => ({
    ...filter,
    view: { ...filter.view, filter: { ...NO_FILTER, ...filter.view.filter } },
  }));
}

const logOutText = (unsent: number) =>
  `The issues on this Mac are removed. ${unsent > 0 ? unsentText(unsent) : "Unfinished texts, saved filters, dashboards and the order of the statuses stay for your return."}`;

function onWidthChange(handle: () => void) {
  const query = narrow();
  query.addEventListener("change", handle);
  return () => query.removeEventListener("change", handle);
}

/**
 * Where the window shows a field of the issue. The open issue comes before its row or card. On a
 * dashboard, it can have several rows, and the selected one comes first.
 */
function findField(issue: Issue, field: Picked["field"]) {
  if (field === "any") return;
  const id = typeof field === "object" ? field.id : field;
  const order = (place: Element) => ["true", "false"].indexOf(place.getAttribute("aria-selected") ?? "");
  const places = [...document.querySelectorAll(`[data-issue="${CSS.escape(issue.id)}"]`)].sort(
    (a, b) => order(a) - order(b),
  );
  const isVisible = (element: Element) => element.getClientRects().length > 0;
  const fields = places.flatMap((place) => [...place.querySelectorAll(`[data-field="${id}"]`)]);
  return fields.find(isVisible) ?? places.find(isVisible);
}
