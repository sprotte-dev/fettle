import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  FilterChoice,
  ListId,
  ListState,
  ProjectChoice,
  SavedFilter,
  SyncStatus,
} from "../backend";
import { shownState } from "../lists/shownState";
import { ACTIONS, useActions, useProvide, type ActionId } from "../shared/actions";
import { PlusIcon, SettingsIcon, StateIcon } from "../shared/icons";
import { MenuItems } from "../shared/Menu";
import { listKey } from "../shared/saved";
import { tip } from "../shared/Tooltip";
import { savedWidth, SidebarEdge } from "./SidebarEdge";
import "./Sidebar.css";

const OWN_LISTS: [ActionId, string, ListId][] = [
  ["inbox", "Inbox", { kind: "inbox" }],
  ["mine", "My issues", { kind: "mine" }],
  ["sprint", "Current sprint", { kind: "sprint" }],
  ["recent", "Recently opened", { kind: "recent" }],
];

const SETUP: [ActionId, () => ReactNode][] = [
  ["projects", PlusIcon],
  ["jiraFilters", PlusIcon],
  ["settings", SettingsIcon],
];

/** The name of a list or board, as the sidebar shows it. */
export function titleOf(list: ListId, projects: ProjectChoice[], jiraFilters: FilterChoice[]) {
  switch (list.kind) {
    case "project":
      return projects.find(({ id }) => id === list.id)?.name ?? "";
    case "board":
      return projects.flatMap(({ boards }) => boards).find(({ id }) => id === list.id)?.name ?? "";
    case "filter":
      return jiraFilters.find(({ id }) => id === list.id)?.name ?? "";
    default:
      return OWN_LISTS.find(([, , { kind }]) => kind === list.kind)![1];
  }
}

/** Whether the user can still go there. */
export function isKnown(list: ListId, projects: ProjectChoice[], jiraFilters: FilterChoice[]) {
  switch (list.kind) {
    case "project":
      return projects.some(({ id }) => id === list.id);
    case "board":
      return projects.some(({ boards }) => boards.some(({ id }) => id === list.id));
    case "filter":
      return jiraFilters.some(({ id }) => id === list.id);
    default:
      return true;
  }
}

interface Props {
  current: ListId;
  /** The saved filter on the screen, which belongs to `current`. */
  currentFilter: SavedFilter | undefined;
  /** Those the user has chosen. */
  projects: ProjectChoice[];
  jiraFilters: FilterChoice[];
  /** Those the user has saved in Fettle. */
  filters: SavedFilter[];
  /** Missing while they are read. */
  states: [ListId, ListState][] | undefined;
  /** The number of issues with news. */
  unread: number;
  sync: SyncStatus | undefined;
  /** Lies on top of the list, because the window is small. */
  isOverlay: boolean;
}

export function Sidebar(props: Props) {
  const { current, currentFilter, projects, jiraFilters, filters, states, unread, sync, isOverlay } = props;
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
    nav.current?.querySelector<HTMLElement>("[aria-current]")?.focus();
    return () => previous?.focus();
  }, [isOverlay]);

  const item = (list: ListId, name: string, action?: ActionId) => (
    <button
      type="button"
      className={list.kind}
      aria-current={!currentFilter && listKey(list) === listKey(current) ? "page" : undefined}
      {...(action && tip(ACTIONS[action].name, action))}
      onClick={() => shell.showList(list)}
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
        <div className="window-buttons" data-tauri-drag-region />
        <div className="items">
          {OWN_LISTS.map(([action, name, list]) => (
            <Fragment key={action}>{item(list, name, action)}</Fragment>
          ))}
          {filters.length > 0 && (
            <section aria-label="Saved filters">
              <h2>Saved filters</h2>
              {filters.map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  aria-current={filter.id === currentFilter?.id ? "page" : undefined}
                  onClick={() => shell.showFilter(filter)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({ filter, anchor: { x: event.clientX, y: event.clientY } });
                  }}
                >
                  <span className="name">{filter.name}</span>
                </button>
              ))}
            </section>
          )}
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
            </section>
          ))}
        </div>
        <div className="setup">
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
