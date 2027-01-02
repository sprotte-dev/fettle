import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  Dashboard,
  FilterChoice,
  ListId,
  ListState,
  ProjectChoice,
  SavedFilter,
  SyncStatus,
} from "../backend";
import { NEW_QUERY, OWN_LISTS, projectOf } from "../lists/names";
import { shownState } from "../lists/shownState";
import { ACTIONS, useActions, useProvide, type ActionId, type Ways } from "../shared/actions";
import {
  BackIcon,
  ChevronIcon,
  KeyIcon,
  PlusIcon,
  SettingsIcon,
  StateIcon,
  UpdateIcon,
} from "../shared/icons";
import { isForTab } from "../shared/keys";
import { MenuItems } from "../shared/Menu";
import { listKey } from "../shared/saved";
import { ActionButton, tip } from "../shared/Tooltip";
import { savedWidth, SidebarEdge } from "./SidebarEdge";
import "./Sidebar.css";

const OWN_ACTIONS: (keyof typeof OWN_LISTS)[] = ["inbox", "mine", "sprint", "recent"];

const SETUP: [ActionId, () => ReactNode][] = [
  ["projects", PlusIcon],
  ["jiraFilters", PlusIcon],
  ["settings", SettingsIcon],
];

/** A list, a board or a dashboard. */
export type Place = ListId | { kind: "dashboard"; id: string };

interface Props {
  /** Missing while an issue has the tab for itself. */
  current: Place | undefined;
  /** The saved filter on the screen, which belongs to `current`. */
  currentFilter: SavedFilter | undefined;
  /** Those the user has chosen. */
  projects: ProjectChoice[];
  jiraFilters: FilterChoice[];
  /** Those the user has saved in Fettle. */
  filters: SavedFilter[];
  dashboards: Dashboard[];
  /** Missing while they are read. */
  states: [ListId, ListState][] | undefined;
  /** The number of issues with news. */
  unread: number;
  sync: SyncStatus | undefined;
  /** The number of a newer version of Fettle. */
  newVersion: string | undefined;
  onUpdate: () => void;
  /** Set while the API token is about to expire. */
  onRenewLogin: (() => void) | undefined;
  ways: Ways;
  /** Lies on top of the list, because the window is small. */
  isOverlay: boolean;
}

export function Sidebar(props: Props) {
  const { current, currentFilter, projects, jiraFilters, filters, dashboards, states } = props;
  const { unread, sync, newVersion, onUpdate, onRenewLogin, ways, isOverlay } = props;
  const releasesOf =
    !currentFilter && current?.kind === "release" ? projectOf(current, projects) : undefined;
  const actions = useActions();
  const { shell } = actions;
  const nav = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(savedWidth);
  const [menu, setMenu] = useState<{ filter: SavedFilter; anchor: { x: number; y: number } }>();
  const stateByKey = new Map(states?.map(([list, state]) => [listKey(list), state]));

  useProvide("overlay", isOverlay ? { close: shell.toggleSidebar } : undefined);
  useEffect(() => {
    if (!isOverlay) return;
    const previous = document.activeElement as HTMLElement | null;
    const current = nav.current?.querySelector<HTMLElement>("[aria-current]");
    // An issue in a tab of its own is in no list.
    (current ?? nav.current?.querySelector<HTMLElement>(".items button"))?.focus();
    return () => previous?.focus();
  }, [isOverlay]);

  const item = (list: ListId, name: string, action?: ActionId) => (
    <button
      type="button"
      className={list.kind}
      aria-current={
        !currentFilter && current && listKey(list) === listKey(current)
          ? "page"
          : list.kind === "releases" && list.id === releasesOf?.id
            ? "true"
            : undefined
      }
      {...(action && tip(ACTIONS[action].name, action))}
      onClick={(event) => shell.showList(list, isForTab(event))}
    >
      <span className="name">{name}</span>
      {list.kind === "inbox" && unread > 0 && (
        <span className="unread" aria-label={`${unread} unread`}>
          {unread}
        </span>
      )}
      {states && <StateIcon state={shownState(list, stateByKey.get(listKey(list)), sync)} />}
    </button>
  );

  return (
    <>
      {isOverlay && <div className="sidebar-backdrop" onClick={shell.toggleSidebar} />}
      <nav ref={nav} className="sidebar" aria-label="Lists" style={{ width }}>
        <div className="window-buttons" data-tauri-drag-region="deep">
          <ActionButton action="back" disabled={!ways.back}>
            <BackIcon />
          </ActionButton>
          <ActionButton action="forward" disabled={!ways.forward}>
            <ChevronIcon />
          </ActionButton>
        </div>
        <div className="items">
          {OWN_ACTIONS.map((kind) => (
            <Fragment key={kind}>{item({ kind }, OWN_LISTS[kind], kind)}</Fragment>
          ))}
          <section aria-label="Dashboards">
            <h2>
              Dashboards
              <ActionButton action="createDashboard">
                <PlusIcon />
              </ActionButton>
            </h2>
            {dashboards.map((dashboard) => (
              <button
                key={dashboard.id}
                type="button"
                aria-current={
                  current?.kind === "dashboard" && current.id === dashboard.id ? "page" : undefined
                }
                onClick={(event) => shell.showDashboard(dashboard.id, isForTab(event))}
                onContextMenu={(event) => {
                  event.preventDefault();
                  shell.showDashboardMenu(dashboard, { x: event.clientX, y: event.clientY });
                }}
              >
                <span className="name">{dashboard.name}</span>
              </button>
            ))}
          </section>
          <section aria-label="Saved filters">
            <h2>
              Saved filters
              <ActionButton
                action="query"
                // The key would go to the query on the screen instead.
                onClick={(event) => shell.showList(NEW_QUERY, isForTab(event))}
              >
                <PlusIcon />
              </ActionButton>
            </h2>
            {filters.map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-current={filter.id === currentFilter?.id ? "page" : undefined}
                onClick={(event) => shell.showFilter(filter, isForTab(event))}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ filter, anchor: { x: event.clientX, y: event.clientY } });
                }}
              >
                <span className="name">{filter.name}</span>
              </button>
            ))}
          </section>
          {jiraFilters.length > 0 && (
            <section aria-label="Jira filters">
              <h2>Jira filters</h2>
              {jiraFilters.map(({ id, name }) => (
                <Fragment key={id}>{item({ kind: "filter", id }, name)}</Fragment>
              ))}
            </section>
          )}
          {projects.map((project) => (
            <section key={project.id} aria-label={project.name}>
              {item({ kind: "project", id: project.id }, project.name)}
              {project.boards.map((board) => (
                <Fragment key={board.id}>
                  {item({ kind: "board", id: board.id }, board.name)}
                </Fragment>
              ))}
              {item({ kind: "releases", id: project.id }, "Releases")}
            </section>
          ))}
        </div>
        <div className="setup">
          {onRenewLogin && (
            <button type="button" className="notable" onClick={onRenewLogin}>
              <KeyIcon /> Renew your login
            </button>
          )}
          {newVersion !== undefined && (
            <button type="button" className="notable" onClick={onUpdate}>
              <UpdateIcon /> Update to {newVersion}
            </button>
          )}
          {SETUP.map(([action, Icon]) => (
            <button
              key={action}
              type="button"
              {...tip(ACTIONS[action].name, action)}
              onClick={() => actions.run(action)}
            >
              <Icon /> {ACTIONS[action].name}
            </button>
          ))}
        </div>
        <SidebarEdge sidebar={nav} onResize={setWidth} />
      </nav>
      {menu && (
        <MenuItems
          name={menu.filter.name}
          items={[
            { name: "Rename", run: () => shell.renameFilter(menu.filter) },
            { name: "Delete", run: () => shell.deleteFilter(menu.filter) },
          ]}
          anchor={menu.anchor}
          onClose={() => setMenu(undefined)}
        />
      )}
    </>
  );
}
