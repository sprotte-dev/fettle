import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  flagEdit,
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
  saveIssuesInTabs,
  saveStatusOrder,
  showLists,
  takeClick,
  type Dashboard,
  type Issue,
  type KnownStatus,
  type ListField,
  type ListId,
  type NewVersion,
  type ProjectChoice,
  type SavedFilter,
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
import { projectOf, titleOf } from "../lists/names";
import { findSelectionBar } from "../lists/SelectionBar";
import { StatusOrderDialog } from "../lists/StatusOrderDialog";
import { useRank } from "../lists/useArrangement";
import { useStatusOrder } from "../lists/useStatusOrder";
import type { ReleaseTask } from "../releases/actions";
import { findRelease, ReleasesContext } from "../releases/release";
import { ReleaseDialog } from "../releases/ReleaseDialog";
import { ReleasesPage } from "../releases/ReleasesPage";
import { LoginDialog, LoginPage, unsentText } from "../setup/LoginForm";
import { ReportDialog } from "../setup/Report";
import { Settings } from "../setup/Settings";
import { UpdateDialog } from "../setup/UpdateDialog";
import { Updates, UpdatesContext, useUpdates } from "../setup/updates";
import { expiresSoon, needsLogin, useSession } from "../setup/useSession";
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
import { hasNoFocus, isForTab, TEXT_FIELDS } from "../shared/keys";
import { Menu, MenuItems } from "../shared/Menu";
import { Message, Page } from "../shared/Page";
import { FieldPicker, type Picked } from "../shared/FieldPicker";
import { SeveralPicker, type SeveralPicked } from "../shared/severalPickers";
import { isDialogOpen, type Anchor } from "../shared/Popover";
import {
  announceLocal,
  keepOpened,
  listKey,
  Memory,
  MemoryContext,
  saveEdit,
  useChanged,
  useEdited,
  useSaved,
  useUnchanged,
} from "../shared/saved";
import { Saver } from "../shared/saver";
import { COMPUTER } from "../shared/system";
import { Tooltip } from "../shared/Tooltip";
import { SiteContext } from "../shared/urls";
import { pageKey } from "../shared/useFilter";
import { FilterDialog, type FilterTask } from "./FilterDialogs";
import { FirstProjects } from "./FirstProjects";
import { Footer } from "./Footer";
import { JiraFilterPicker } from "./JiraFilterPicker";
import { ListFieldsPicker, MainFieldsPicker, withDistinctNames } from "./ListFieldsPicker";
import { ProjectPicker } from "./ProjectPicker";
import { SearchDialog } from "./SearchDialog";
import {
  besideList,
  go,
  goBack,
  goForward,
  isSamePlace,
  MINE,
  openIssue,
  replace,
  withoutIssue,
  type History,
  type Route,
} from "./history";
import { IssueElsewhere, ListElsewhere } from "./Elsewhere";
import { BrokenIssue, BrokenPage, BrokenWindow, Rescue } from "./Rescue";
import { Shortcuts } from "./Shortcuts";
import { Sidebar, type Place } from "./Sidebar";
import { SplitEdge } from "./SplitEdge";
import { TabBar } from "./TabBar";
import {
  addTab,
  alone,
  changeRoutes,
  cleanTabs,
  closeTab,
  groupOf,
  groupsOf,
  has,
  inTab,
  isWaiting,
  leaveGoneIssue,
  moveOn,
  openBeside,
  openInTab,
  otherHalf,
  savedMine,
  savedTabs,
  saveTabs,
  separate,
  setShare,
  settleHalves,
  show,
  tabOf,
  tabsWith,
  visit,
  type Tab,
  type Tabs,
} from "./tabs";
import { useKeyboard } from "./useKeyboard";
import { isSideClick, useMouseButtons } from "./useMouseButtons";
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
  | "renewLogin"
  | "logOut"
  | "report"
  /** The one that the user decides about, even when Fettle finds another one meanwhile. */
  | NewVersion;

/** Below this width, an open issue always covers the list. `App.css` has the same number. */
const narrow = () => matchMedia("(max-width: 760px)");

/** Where the dashboard is saved that Fettle starts with. Empty for "My issues". */
const START = "start";
const TABS = "tabs";

const startOf = (id: string | null | undefined): Route => ({
  place: id ? { kind: "dashboard", id } : MINE,
});

/** Another list, filter or visit is another page. */
const visitKey = ({ place, filterId, visit }: Route) =>
  [place && listKey(place), filterId, visit].join(" ");

/** A list that the filter was saved for before does not belong to it any more. */
const withoutOldFilter = (route: Route, { id, view }: SavedFilter): Route =>
  route.filterId === id && route.place && listKey(route.place) !== listKey(view.list)
    ? { ...route, filterId: undefined }
    : route;

const NOTICE_TIME = 4000;
/** By then, the first list is on the screen. */
const EDITOR_DELAY = 500;

const LIST_HINTS: ActionId[] = ["open", "status", "assignee", "filter"];
const PROJECT_HINTS: ActionId[] = ["open", "status", "filter", "switchLayout"];
const BOARD_HINTS: ActionId[] = ["open", "cardRight", "status", "filter"];
const RELEASES_HINTS: ActionId[] = ["create"];
const INBOX_HINTS: ActionId[] = ["open", "preview", "read", "readAll"];
const DASHBOARD_HINTS: ActionId[] = ["open", "status", "columnRight", "tileMenu", "addToDashboard"];
const ISSUE_HINTS: ActionId[] = ["status", "assignee", "comment", "fullView", "close"];
const NARROW_HINTS = ISSUE_HINTS.filter((id) => id !== "fullView");
const ALONE_HINTS: ActionId[] = ["status", "assignee", "comment"];
const TAB_HINTS: ActionId[] = [...ALONE_HINTS, "nextTab", "closeTab"];

interface Layout {
  isSplit: boolean;
  /** Whether an open issue covers its list in any case. */
  alwaysCovers: boolean;
  /** Whether there is another tab to go to. */
  hasGroups: boolean;
}

function hintsFor(route: Route, layout: Layout): ActionId[] {
  const hints = hintsIn(route, layout);
  return layout.isSplit ? [...hints.slice(0, 4), "otherHalf"] : hints;
}

function hintsIn({ place, issue }: Route, { alwaysCovers, hasGroups }: Layout) {
  if (!place) return hasGroups ? TAB_HINTS : ALONE_HINTS;
  if (issue) return alwaysCovers ? NARROW_HINTS : ISSUE_HINTS;
  const { kind } = place;
  if (kind === "dashboard") return DASHBOARD_HINTS;
  if (kind === "board") return BOARD_HINTS;
  if (kind === "inbox") return INBOX_HINTS;
  if (kind === "releases") return RELEASES_HINTS;
  return kind === "project" ? PROJECT_HINTS : LIST_HINTS;
}

export function App() {
  const [updates] = useState(() => new Updates());
  useEffect(() => updates.start(), [updates]);
  return (
    <UpdatesContext value={updates}>
      <Rescue part="window" fallback={(retry) => <BrokenWindow onRetry={retry} />}>
        <SessionWindow />
      </Rescue>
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
  const [newIssue] = useState(() => new NewIssueStore(account));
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
  useEdited(account, (issueId, edit) => {
    if (edit.field === "status") void drafts.forget(issueId, statusForm(edit.value.id));
    void drafts.follow(issueId, edit);
  });
  useDropGuard();
  useEffect(() => {
    const timer = setTimeout(loadEditor, EDITOR_DELAY);
    return () => clearTimeout(timer);
  }, []);
  function brokenWindow(retry: () => void) {
    // The tabs would bring it back.
    const goToMine = () => {
      memory.store(TABS, savedMine);
      retry();
    };
    return <BrokenWindow onRetry={retry} onMine={goToMine} />;
  }
  return (
    <MemoryContext value={memory}>
      <DraftsContext value={drafts}>
        <NewIssueContext value={newIssue}>
          <UploadsContext value={uploads}>
            <UnfinishedContext value={unfinished}>
              <Rescue part="window" fallback={brokenWindow}>
                <Window {...{ savers, session, isNew }} />
              </Rescue>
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
  const [tabs, setAllTabs] = useState(
    () => savedTabs(memory.stored(TABS)) ?? tabsWith([startOf(startId)]),
  );
  const setTabs = (change: (tabs: Tabs) => Tabs) =>
    setAllTabs((tabs) => settleHalves(tabs, change(tabs)));
  const [dialog, setDialog] = useState<Dialog>();
  const [filterTask, setFilterTask] = useState<FilterTask>();
  const [dashboardTask, setDashboardTask] = useState<DashboardTask>();
  const [releaseTask, setReleaseTask] = useState<ReleaseTask>();
  const [dashboardMenu, setDashboardMenu] = useState<{ dashboard: Dashboard; anchor: Anchor }>();
  const [statusDialog, setStatusDialog] = useState<{ anchor?: Anchor }>();
  const [fieldDialog, setFieldDialog] = useState<{ isMain?: boolean; anchor?: Anchor }>();
  const [creating, setCreating] = useState<Start>();
  /** Both keep their issue even if a sync moves the selection meanwhile. */
  const [picker, setPicker] = useState<Picked>();
  const [severalPicker, setSeveralPicker] = useState<SeveralPicked>();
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

  const hideOverlay = () =>
    setSidebar((current) =>
      current.isShownNarrow ? { ...current, isShownNarrow: false } : current,
    );
  /** Of every tab that the user has left, whether the focus was in its open issue. */
  const [wasInIssue] = useState(() => new Map<number, boolean>());
  const [allActions] = useState(() => new Map<number, Actions>());
  const shownTabs = useRef(tabs);
  useLayoutEffect(() => {
    shownTabs.current = tabs;
    for (const id of allActions.keys()) {
      if (has(tabs.all, id)) continue;
      allActions.delete(id);
      wasInIssue.delete(id);
    }
  }, [tabs, allActions, wasInIssue]);
  function rememberFocus() {
    const { activeId } = shownTabs.current;
    wasInIssue.set(activeId, actionsOf(activeId).parts.panel?.hasFocus() ?? false);
  }
  /** Another tab gets the focus where the user has left it. */
  function changeTabs(change: (tabs: Tabs) => Tabs, hidesOverlay = false) {
    const { activeId: leftId } = shownTabs.current;
    rememberFocus();
    flushSync(() => {
      setTabs(change);
      if (hidesOverlay) hideOverlay();
    });
    if (shownTabs.current.activeId !== leftId) flushSync(hideOverlay);
    // The tab bar leaves together with the second tab, and takes the focus with it.
    else if (!hasNoFocus()) return;
    focusPage();
  }
  /** An issue that covers its list gets the focus in any case. */
  function changeAndFocus(id: number, change: (tabs: Tabs) => Tabs, takesFocus: boolean) {
    changeTabs(change, true);
    if (shownTabs.current.activeId !== id) return;
    const { panel } = actionsOf(id).parts;
    if (takesFocus || panel?.coversView) panel?.focus();
  }
  function focusPage() {
    const { activeId } = shownTabs.current;
    const { panel, view } = actionsOf(activeId).parts;
    if (panel && (panel.coversView || wasInIssue.get(activeId))) return panel.focus();
    // A page that is still loading takes it later, but only from nobody. A dialog keeps it.
    if (!isDialogOpen()) (document.activeElement as HTMLElement | null)?.blur();
    view?.focus?.();
  }
  /** The focus has moved to this half. */
  function activate(id: number) {
    if (shownTabs.current.activeId === id) return;
    rememberFocus();
    setTabs((tabs) => show(tabs, id));
  }
  /** The user clicks in this half. Not everything there takes the focus out of the other one. */
  function press(id: number) {
    if (shownTabs.current.activeId !== id) changeTabs((tabs) => show(tabs, id));
  }

  /** What the user can do in the tab with this ID. */
  const [actionsOf] = useState(() => {
    const openFilter = (task: FilterTask) => setFilterTask((current) => current ?? task);
    const toggle = (dialog: Dialog) => setDialog((open) => (open === dialog ? undefined : dialog));
    /** Every visit to a saved filter or a query gets another number. */
    let visits = 0;
    /** The same for all tabs. */
    const common = {
      account: memory.account,
      newTab: () =>
        changeTabs((tabs) => show(addTab(tabs, startOf(memory.stored(START))), tabs.nextId)),
      isNarrow: () => narrow().matches,
      leaveGoneIssue(id) {
        // React cannot show the other tab while it still runs the effects of this one.
        queueMicrotask(() => changeTabs((tabs) => leaveGoneIssue(tabs, id)));
      },
      create: (parent) => setCreating({ parent }),
      watch({ id, key }, isWatching) {
        const saving = saveEdit(memory.account, id, { field: "watching", value: isWatching });
        void common.tell(saving, `${isWatching ? "Watching" : "No longer watching"} ${key}`);
      },
      flag({ id, key }, isFlagged) {
        const saving = flagEdit(memory.account, id, isFlagged).then((edit) =>
          saveEdit(memory.account, id, edit),
        );
        void common.tell(saving, isFlagged ? `Flagged ${key}` : `Removed the flag of ${key}`);
      },
      pickForAll: (field, ticked, anchor) =>
        setSeveralPicker({ field, ticked, anchor: anchor ?? findSelectionBar() }),
      showMenu: (issue, anchor) => setMenu({ issue, anchor }),
      tell: (work, done?: string) =>
        work.then(
          () => done !== undefined && setNotice({ text: done }),
          (error) => setNotice({ text: String(error) }),
        ),
      saveFilter: (view, current) => openFilter({ kind: "save", view, current }),
      renameFilter: (filter) => openFilter({ kind: "rename", filter }),
      deleteFilter: (filter) => openFilter({ kind: "delete", filter }),
      createDashboard: () => setDashboardTask({ kind: "create" }),
      renameDashboard: (dashboard) => setDashboardTask({ kind: "rename", dashboard }),
      deleteDashboard: (dashboard) => setDashboardTask({ kind: "delete", dashboard }),
      startWith(dashboard) {
        saveStart(dashboard?.id);
        setNotice({ text: `Fettle now starts with ${dashboard?.name ?? "My issues"}` });
      },
      showDashboardMenu: (dashboard, anchor) => setDashboardMenu({ dashboard, anchor }),
      addToDashboard: (source, hasUnsaved) => setDashboardTask({ kind: "add", source, hasUnsaved }),
      manageRelease: setReleaseTask,
      arrangeStatuses: (anchor) => setStatusDialog({ anchor }),
      chooseFields: (anchor) => setFieldDialog({ anchor }),
      chooseMainFields: (anchor) => setFieldDialog({ isMain: true, anchor }),
      toggleSearch: () => toggle("search"),
      toggleProjects: () => toggle("projects"),
      toggleJiraFilters: () => toggle("jiraFilters"),
      toggleShortcuts: () => toggle("shortcuts"),
      // The menu of the app and the window can both react to the same key.
      openSettings: () => setDialog("settings"),
      toggleSidebar() {
        const toggle = () =>
          flushSync(() =>
            setSidebar(({ isShown, isShownNarrow }) =>
              narrow().matches
                ? { isShown, isShownNarrow: !isShownNarrow }
                : { isShown: !isShown, isShownNarrow },
            ),
          );
        const { current: tabs } = shownTabs;
        groupOf(tabs, tabs.activeId).reduce((change, { id }) => {
          const { panel } = actionsOf(id).parts;
          return panel ? () => panel.keepPlace(change) : change;
        }, toggle)();
      },
    } satisfies Partial<Shell>;

    function actionsFor(id: number) {
      const visitHere = (next: (route: Route) => Route) =>
        changeTabs((tabs) => visit(tabs, id, (history) => go(history, next(history.route))), true);
      const visitPlace = (route: Route, isInTab = false) =>
        isInTab ? changeTabs((tabs) => openInTab(tabs, route)) : visitHere(() => route);
      const change = (change: (history: History) => History) =>
        setTabs((tabs) => inTab(tabs, id, change));
      function showIssue(issue: Issue, takesFocus: boolean, commentId?: string, isFull?: boolean) {
        const options = { commentId, isFull, isPassing: !takesFocus };
        const open = (history: History) => openIssue(history, issue, options);
        // Without the focus, the user is still moving through the list, unless it is the first one.
        const isMoving = !takesFocus && actions.parts.panel !== undefined;
        const change = isMoving ? inTab : visit;
        changeAndFocus(id, (tabs) => change(tabs, id, open), takesFocus);
      }
      // Otherwise, a sync could remove it before the user gets there.
      const keep = ({ id }: Issue) => void common.tell(keepOpened(memory, id));
      const actions: Actions = new Actions({
        ...common,
        showList(list, inTab) {
          // Its text field then starts again as well.
          const visit = list.kind === "query" ? ++visits : undefined;
          visitPlace({ place: list, visit }, inTab);
        },
        showFilter({ id, view }, inTab) {
          const route: Route = { place: view.list, filterId: id, visit: ++visits };
          // A tab that shows it already keeps what the user has changed there.
          const isShown =
            inTab && shownTabs.current.all.some(({ history }) => isSamePlace(history.route, route));
          if (!isShown) {
            const key = pageKey(view.list, id);
            memory.places.delete(`filter:${key}`);
            memory.places.delete(`arrangement:${key}`);
          }
          visitPlace(route, inTab);
        },
        runQuery: (jql) =>
          visitHere((route) => ({ ...withoutIssue(route), place: { kind: "query", id: jql } })),
        showDashboard: (id, inTab) => visitPlace({ place: { kind: "dashboard", id } }, inTab),
        open: (issue, takesFocus, commentId) => showIssue(issue, takesFocus, commentId),
        openFull(issue, commentId) {
          const { panel } = actions.parts;
          const expand = () => showIssue(issue, true, commentId, true);
          if (panel?.issue?.id === issue.id) panel.keepPlace(expand);
          else expand();
        },
        openInTab(issue, commentId) {
          changeTabs((tabs) => openInTab(tabs, alone(issue, commentId)));
          keep(issue);
        },
        openBeside(issue, commentId) {
          changeTabs((tabs) => openBeside(tabs, id, alone(issue, commentId)));
          keep(issue);
        },
        leaveFull() {
          const { panel } = actions.parts;
          panel?.keepPlace(() =>
            flushSync(() => change((history) => replace(history, besideList(history.route)))),
          );
          // The button that was clicked can have it.
          panel?.focus();
        },
        alwaysCovers: () => narrow().matches || otherHalf(shownTabs.current, id) !== undefined,
        isActive: () => shownTabs.current.activeId === id,
        closeIssue: () => change((history) => go(history, withoutIssue(history.route))),
        pick(field, issue, anchor, isTicked) {
          if (typeof field === "object" && field.type === "longText") {
            return actions.parts.panel?.editField?.(field.id);
          }
          setPicker({ field, issue, anchor: anchor ?? findField(issue, field), isTicked });
        },
      });
      return actions;
    }

    return (id: number) => {
      const actions = allActions.get(id) ?? actionsFor(id);
      allActions.set(id, actions);
      return actions;
    };
  });
  const { activeId } = tabs;
  const actions = actionsOf(activeId);
  const { history } = tabOf(tabs, activeId);
  useEffect(() => memory.store(TABS, saveTabs(tabs)), [memory, tabs]);
  // The one on the screen is among the last ones anyway.
  const inTabs = useUnchanged(
    tabs.all.flatMap(({ id, history: { route } }) =>
      route.issue && (id !== tabs.activeId || !route.place) ? [route.issue.id] : [],
    ),
  );
  const { tell } = actions.shell;
  useEffect(() => {
    tell(saveIssuesInTabs(memory.account, inTabs));
  }, [tell, memory, inTabs]);
  const hasPast = history.past.length > 0;
  const hasFuture = history.future.length > 0;
  const hasTabs = tabs.all.length > 1;
  const hasGroups = groupsOf(tabs).length > 1;
  const otherId = otherHalf(tabs, activeId)?.id;
  const isSplit = otherId !== undefined;
  const alwaysCovers = isNarrow || isSplit;
  const ways = useMemo((): Ways => {
    /** The focus follows, as after a click on a link. */
    const move = (step: (history: History) => History) => () =>
      changeAndFocus(activeId, (tabs) => inTab(tabs, activeId, step), true);
    return {
      ...(hasTabs && { closeTab: () => changeTabs((tabs) => closeTab(tabs, activeId)) }),
      ...(hasGroups && {
        nextTab: () => changeTabs((tabs) => moveOn(tabs, 1)),
        previousTab: () => changeTabs((tabs) => moveOn(tabs, -1)),
      }),
      ...(isSplit && {
        otherHalf: () => changeTabs((tabs) => show(tabs, otherId)),
        separate: () => changeTabs((tabs) => separate(tabs, activeId)),
      }),
      back: hasPast ? move(goBack) : undefined,
      forward: hasFuture ? move(goForward) : undefined,
    };
    // The functions for tabs do the same in every render.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, otherId, isSplit, hasPast, hasFuture, hasTabs, hasGroups]);
  useLayoutEffect(() => {
    actions.provide("ways", ways);
    return () => actions.provide("ways", undefined);
  }, [actions, ways]);
  useKeyboard(actions, typeof dialog === "string" ? dialog : undefined);
  useMouseButtons(actions);
  useSettingsMenu(actions.shell.openSettings);
  useNotifications(actions.shell, memory.account);

  const { value: allProjects, error: databaseError } = useSaved({
    key: "projects",
    read: () => listProjects(memory.account),
    isAffected: (changed) => changed.projects,
  });
  const { value: allJiraFilters, error: jiraFiltersError } = useSaved({
    key: "filters",
    read: () => listFilters(memory.account),
    isAffected: (changed) => changed.projects,
  });
  const siteFields = useSaved({
    key: "listFields",
    read: () => listFields(memory.account),
    isAffected: (changed) => changed.projects,
  });
  const { value: allFilters, error: filtersError } = useSaved({
    key: "savedFilters",
    read: () => readSavedFilters(memory),
    isAffected: ({ local }) => local === "savedFilters",
  });
  const { value: states } = useSaved({
    key: "states",
    read: () => listStates(memory.account),
    isAffected: (changed) => changed.lists.length > 0,
  });
  const inbox = useSaved({
    key: "inbox",
    read: () => readInbox(memory.account),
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
      (allFilters ?? []).filter(
        ({ view }) => titleOf(view.list, projects, jiraFilters) !== undefined,
      ),
    [allFilters, projects, jiraFilters],
  );
  const searchable = useMemo(
    () => [
      ...ACTION_IDS.map((id) => ACTIONS[id]),
      ...projects.flatMap(({ id, name, boards, releases }) => [
        goTo(name, { kind: "project", id }),
        ...boards.map((board) => goTo(board.name, { kind: "board", id: board.id })),
        goTo(`${name} releases`, { kind: "releases", id }),
        ...releases
          .filter((release) => !release.isArchived)
          .map((release) => goTo(release.name, { kind: "release", id: release.id })),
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

  /** The project of every release so far, to show the others when one is gone. */
  const homes = useRef(new Map<string, string>());
  for (const { releases } of projects) {
    for (const { id, projectId } of releases) homes.current.set(id, projectId);
  }

  /** The user or Jira can remove what is on the screen or on the way back. */
  function settle(route: Route): Route {
    const { place, filterId } = route;
    if (!place) return route;
    if (place.kind === "dashboard") {
      const isGone = dashboards && !dashboards.some(({ id }) => id === place.id);
      return isGone ? { ...route, place: MINE } : route;
    }
    if (allProjects && allJiraFilters && titleOf(place, projects, jiraFilters) === undefined) {
      const projectId = place.kind === "release" && homes.current.get(place.id);
      const isKnown = projects.some(({ id }) => id === projectId);
      return { place: projectId && isKnown ? { kind: "releases", id: projectId } : MINE };
    }
    const isGone =
      knownSources && filterId !== undefined && !filters.some(({ id }) => id === filterId);
    return isGone ? { ...route, filterId: undefined } : route;
  }
  const settled = cleanTabs(tabs, settle);
  if (settled !== tabs) setTabs(() => settled);

  const filterOf = ({ filterId }: Route) => filters.find(({ id }) => id === filterId);
  const dashboardOf = ({ place }: Route) =>
    place?.kind === "dashboard" ? dashboards?.find(({ id }) => id === place.id) : undefined;

  /** Of the filter, or else of what it filters. */
  function nameOf(route: Route) {
    const { place } = route;
    if (!place) return;
    if (place.kind === "dashboard") return dashboardOf(route)?.name;
    return filterOf(route)?.name ?? titleOf(place, projects, jiraFilters);
  }

  function listsIn(route: Route): ListId[] {
    const { place } = route;
    if (!place) return [];
    const tiles = dashboardOf(route)?.columns.flat() ?? [];
    const lists =
      place.kind === "dashboard"
        ? tiles.flatMap(({ source }) => findSource(source, sources)?.list ?? [])
        : [place];
    return lists.flatMap((list) => {
      // The name, the dates and the status of a release come from there.
      const release = list.kind === "release" && findRelease(projects, list.id);
      return release ? [{ kind: "releases", id: release.projectId }, list] : [list];
    });
  }
  const { place, filterId } = history.route;
  /** What is on the screen: one tab, or two side by side. */
  const halves = isNarrow ? [tabOf(tabs, activeId)] : groupOf(tabs, activeId);
  const visible = new Map(
    halves.flatMap(({ history }) => listsIn(history.route)).map((list) => [listKey(list), list]),
  );
  const showVisible = useEffectEvent(() => {
    void showLists(memory.account, [...visible.values()]);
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
    listProjects(memory.account).then(
      (projects) => {
        // Whoever returns to an account has chosen them before.
        if (projects.some(({ isChosen }) => isChosen)) return;
        setDialog((open) => open ?? "firstProjects");
      },
      // The list says why the database cannot be read.
      () => {},
    );
  }, [isNew, memory.account]);

  useEffect(() => {
    const timer = setTimeout(() => setNotice(undefined), NOTICE_TIME);
    return () => clearTimeout(timer);
  }, [notice]);

  // A narrow window starts without the sidebar every time.
  useEffect(hideOverlay, [isNarrow]);

  // What had the focus before the dialog can be gone, like the page of a removed project.
  useEffect(() => {
    if (dialog || filterTask || dashboardTask || releaseTask || statusDialog || fieldDialog) return;
    if (hasNoFocus()) focusPage();
    // `focusPage` does the same in every render.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [dialog, filterTask, dashboardTask, releaseTask, statusDialog, fieldDialog, actions]);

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

  function page(route: Route & { place: Place }, isCovered: boolean, isActive: boolean) {
    const { place, filterId, visit, issue: open } = route;
    const title = nameOf({ place }) ?? "";
    const filter = filterOf(route);
    const dashboard = dashboardOf(route);
    const marked = isActive ? menu?.issue : undefined;
    const shared = { title, openId: open?.id, isActive, isCovered, marked, sync };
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
    if (place.kind === "releases") {
      const project = projects.find(({ id }) => id === place.id);
      const state = states?.find(([list]) => listKey(list) === listKey(place))?.[1];
      return (
        project && (
          <ReleasesPage
            key={project.id}
            title={title}
            project={project}
            state={state}
            sync={sync}
          />
        )
      );
    }
    // Without it, the page would start with all issues and remember that.
    if (filterId !== undefined && !filter) {
      const error = databaseError ?? jiraFiltersError ?? filtersError;
      return (
        <Page title={title}>
          {error !== undefined && <Message title="The filter could not be loaded" text={error} />}
        </Page>
      );
    }
    // Another list or filter needs another page.
    const key = visitKey({ place, filterId, visit });
    const list = { ...shared, list: place, savedFilter: filter, rank: rank! };
    const release = place.kind === "release" ? findRelease(projects, place.id) : undefined;
    return place.kind === "board" ? (
      <BoardPage {...list} key={key} />
    ) : (
      <ArrangedPage
        {...list}
        key={key}
        release={release}
        projectName={release && projectOf(place, projects)?.name}
        site={session.site}
        statusOrder={statusOrder.own}
        isWithoutProjects={allProjects !== undefined && projects.length === 0}
      />
    );
  }

  /** One tab, or one of the two halves. */
  function half({ id, history: { route } }: Tab) {
    const { place, filterId, visit, issue: open } = route;
    const isActive = id === activeId;
    const isAlone = !place;
    const mustCover = isAlone || alwaysCovers;
    const isFull = !mustCover && open?.isFull === true;
    const isCovered = open !== undefined && (mustCover || isFull);
    const name = nameOf(route) ?? "List";
    const back = isCovered && !isAlone ? name : undefined;
    return (
      <ActionsContext key={id} value={actionsOf(id)}>
        <div
          className="half"
          data-active={isActive || undefined}
          data-covered={isCovered || undefined}
          onPointerDownCapture={(event) => !leavesFocus(event) && press(id)}
          // On the Mac, the buttons at the side of the mouse cause no pointer events.
          onMouseDownCapture={(event) => isSideClick(event) && press(id)}
          // With Cmd or Ctrl as well, because the menu belongs to the half with the keys.
          onContextMenuCapture={() => press(id)}
          onFocusCapture={() => activate(id)}
        >
          {/* It stays mounted behind an open issue, so going back is instant. */}
          {place && (
            <main className="page" inert={isCovered}>
              <Rescue
                part="list"
                subject={visitKey({ place, filterId, visit })}
                fallback={(retry) => (
                  <BrokenPage
                    name={name}
                    isMine={place.kind === "mine" && filterId === undefined}
                    onRetry={retry}
                  />
                )}
              >
                {isWaiting(tabs, id, "list") ? (
                  <ListElsewhere name={name} />
                ) : (
                  page({ ...route, place }, isCovered, isActive)
                )}
              </Rescue>
            </main>
          )}
          {open && (
            <Rescue
              part="issue"
              subject={open.id}
              fallback={(retry) => (
                <BrokenIssue issue={open} {...{ back, isFull, isAlone }} onRetry={retry} />
              )}
            >
              {isWaiting(tabs, id, "issue") ? (
                <IssueElsewhere issue={open} back={back} />
              ) : (
                <IssuePanel
                  {...open}
                  site={session.site}
                  inboxItem={inbox.value?.find(({ issue }) => issue.id === open.id)}
                  back={back}
                  isFull={isFull}
                  isAlone={isAlone}
                />
              )}
            </Rescue>
          )}
        </div>
      </ActionsContext>
    );
  }

  const closeDialog = () => setDialog(undefined);
  const isNote = isWaiting(tabs, activeId, history.route.issue ? "issue" : "list");
  const isSidebarShown = isNarrow ? sidebar.isShownNarrow : sidebar.isShown;
  const FieldsPicker = fieldDialog?.isMain ? MainFieldsPicker : ListFieldsPicker;
  return (
    <Contexts actions={actions} fields={fields} projects={projects} site={session.site}>
      <div
        className={isSidebarShown && !isNarrow ? "app with-sidebar" : "app"}
        data-tabs={hasTabs || undefined}
        onMouseDown={(event) => leavesFocus(event) && event.preventDefault()}
      >
        {isSidebarShown && (
          <Sidebar
            current={place}
            currentFilter={filterOf(history.route)}
            projects={projects}
            filters={filters}
            dashboards={dashboards ?? []}
            jiraFilters={jiraFilters}
            states={states}
            unread={inbox.value?.filter(isUnread).length ?? 0}
            sync={sync}
            newVersion={newVersion?.version}
            onUpdate={() => setDialog(newVersion)}
            onRenewLogin={expiresSoon(session) ? () => setDialog("renewLogin") : undefined}
            isOverlay={isNarrow}
            ways={ways}
          />
        )}
        {hasTabs && <TabBar tabs={tabs} nameOf={nameOf} onChange={changeTabs} />}
        <div
          className="halves"
          data-split={halves.length > 1 || undefined}
          style={{ "--share": halves[0].split?.share } as CSSProperties}
        >
          {halves.map(half)}
          {halves.length > 1 && (
            <SplitEdge
              // Another tab ends the drag.
              key={halves[0].id}
              share={halves[0].split!.share}
              onResize={(share) => setTabs((tabs) => setShare(tabs, activeId, share))}
            />
          )}
        </div>
        <Footer
          notice={notice?.text}
          hints={
            isNote ? ["otherHalf"] : hintsFor(history.route, { isSplit, alwaysCovers, hasGroups })
          }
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
      {severalPicker && (
        <SeveralPicker
          {...severalPicker}
          onClose={() =>
            setSeveralPicker((current) => (current === severalPicker ? undefined : current))
          }
        />
      )}
      {menu && <Menu {...menu} onClose={() => setMenu(undefined)} />}
      {dialog === "search" && (
        <SearchDialog
          actions={searchable}
          projects={allProjects}
          site={session.site}
          onClose={closeDialog}
        />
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
          siteFields={siteFields.value}
          onLogin={() => setDialog("login")}
          onRenewLogin={() => setDialog("renewLogin")}
          onLogOut={() => setDialog("logOut")}
          onProjects={() => setDialog("projects")}
          onJiraFilters={() => setDialog("jiraFilters")}
          onFields={() => {
            closeDialog();
            actions.shell.chooseFields();
          }}
          onMainFields={() => {
            closeDialog();
            actions.shell.chooseMainFields();
          }}
          onUpdate={() => setDialog(newVersion)}
          onReport={() => setDialog("report")}
          onClose={closeDialog}
        />
      )}
      {dialog === "report" && <ReportDialog onClose={closeDialog} />}
      {typeof dialog === "object" && <UpdateDialog found={dialog} onClose={closeDialog} />}
      {(dialog === "login" || dialog === "renewLogin") && (
        <LoginDialog session={session} isRenewal={dialog === "renewLogin"} onClose={closeDialog} />
      )}
      {dialog === "logOut" && (
        <Confirm
          title="Log out?"
          text={logOutText((changes?.waiting ?? 0) + (changes?.rejected.length ?? 0))}
          action="Log out"
          onConfirm={async () => {
            await unfinished.flushAll();
            await logOut();
            await announceLocal(null, "session");
          }}
          onClose={closeDialog}
        />
      )}
      {filterTask && (
        <FilterDialog
          task={filterTask}
          filters={filters}
          onSaved={(saved) => {
            if (saved.id !== filterId) return actions.shell.showFilter(saved);
            // It is on the screen already, but can have had another query before.
            setTabs((tabs) => changeRoutes(tabs, (route) => withoutOldFilter(route, saved)));
          }}
          onDeleted={({ id }) => {
            setTabs((tabs) =>
              inTab(tabs, activeId, (history) =>
                history.route.filterId === id
                  ? replace(history, { ...history.route, filterId: undefined })
                  : history,
              ),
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
          title={nameOf(history.route) ?? ""}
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
      {releaseTask && (
        <ReleaseDialog
          task={releaseTask}
          project={projects.find(({ id }) =>
            releaseTask.kind === "create"
              ? id === releaseTask.projectId
              : id === releaseTask.release.projectId,
          )}
          onDone={(text) => setNotice({ text })}
          onClose={() => setReleaseTask(undefined)}
        />
      )}
      {fieldDialog && (
        <FieldsPicker
          anchor={fieldDialog.anchor}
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
        current={place && projectOf(place, projects)}
        release={place?.kind === "release" ? findRelease(projects, place.id) : undefined}
        onClose={() => setCreating(undefined)}
      />
      <Tooltip />
    </Contexts>
  );
}

interface ContextProps {
  actions: Actions;
  fields: ListField[];
  /** The chosen ones. */
  projects: ProjectChoice[];
  site: string | null;
  children: ReactNode;
}

function Contexts({ actions, fields, projects, site, children }: ContextProps) {
  const releases = useMemo(
    () => new Set(projects.flatMap(({ releases }) => releases.map(({ id }) => id))),
    [projects],
  );
  return (
    <ActionsContext value={actions}>
      <ListFieldsContext value={fields}>
        <ReleasesContext value={releases}>
          <SiteContext value={site}>{children}</SiteContext>
        </ReleasesContext>
      </ListFieldsContext>
    </ActionsContext>
  );
}

/** What a click opens in a new tab leaves the focus where the user is working. */
const leavesFocus = (event: MouseEvent) =>
  isForTab(event) && !(event.target as Element).closest(TEXT_FIELDS);

/** The right-click menu of a dashboard. */
const itemsFor = (dashboard: Dashboard, startId: string | undefined, shell: Shell) => [
  dashboard.id === startId
    ? { name: ACTIONS.startWithMine.name, run: () => shell.startWith(undefined) }
    : { name: ACTIONS.startHere.name, run: () => shell.startWith(dashboard) },
  { name: "Rename", run: () => shell.renameDashboard(dashboard) },
  { name: "Delete", run: () => shell.deleteDashboard(dashboard) },
];

function useSettingsMenu(open: () => void) {
  useEffect(() => {
    const listening = onSettings(() => {
      if (!isDialogOpen()) open();
    });
    return () => {
      void listening.then((stop) => stop());
    };
  }, [open]);
}

/** Shows what the user has clicked in a notification, which can also have started Fettle. */
function useNotifications(shell: Shell, account: string) {
  // Another tab can be on the screen by the time it is known what to show.
  const current = useEffectEvent(() => shell);
  useEffect(() => {
    let active = true;
    async function open() {
      const click = await takeClick();
      if (!active || click?.account !== account) return;
      if (click.issueId === null) return current().showList({ kind: "inbox" });
      const issue = await readIssue(account, click.issueId);
      if (active && issue) current().open(issue, true, click.commentId);
    }
    const check = () => {
      if (active) current().tell(open());
    };
    const listening = onNotification(check);
    listening.then(check, (error) => current().tell(Promise.reject(error)));
    return () => {
      active = false;
      listening.then((stop) => stop()).catch(() => {});
    };
  }, [account]);
}

async function readSavedFilters({ account, names }: Memory) {
  const filters = await listSavedFilters(account);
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
  `The issues on ${COMPUTER} are removed. ${unsent > 0 ? unsentText(unsent) : "Unfinished texts, saved filters, dashboards and the order of the statuses stay for your return."}`;

function onWidthChange(handle: () => void) {
  const query = narrow();
  query.addEventListener("change", handle);
  return () => query.removeEventListener("change", handle);
}

/**
 * Where the window shows a field of the issue. The open issue comes before its row or card. On a
 * dashboard, it can have several rows, and the selected one comes first. In a split view, only the half
 * counts that has the keys.
 */
function findField(issue: Issue, field: Picked["field"]) {
  if (field === "any") return;
  const id = typeof field === "object" ? field.id : field;
  const order = (place: Element) =>
    ["true", "false"].indexOf(place.getAttribute("aria-selected") ?? "");
  const places = [
    ...document.querySelectorAll(`.half[data-active] [data-issue="${CSS.escape(issue.id)}"]`),
  ].sort((a, b) => order(a) - order(b));
  const isVisible = (element: Element) => element.getClientRects().length > 0;
  const fields = places.flatMap((place) => [...place.querySelectorAll(`[data-field="${id}"]`)]);
  return fields.find(isVisible) ?? places.find(isVisible);
}
