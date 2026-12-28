import { Fragment, useEffect, useRef } from "react";
import type { ListId, ListState, ProjectChoice } from "../backend";
import { ACTIONS, useActions, useProvide, type ActionId } from "../shared/actions";
import { StateIcon } from "../shared/icons";
import { listKey } from "../shared/saved";
import { tip } from "../shared/Tooltip";
import "./Sidebar.css";

const OWN_LISTS: [ActionId, string, ListId][] = [
  ["mine", "My issues", { kind: "mine" }],
  ["sprint", "Current sprint", { kind: "sprint" }],
  ["recent", "Recently opened", { kind: "recent" }],
];

/** The name of a list or board, as the sidebar shows it. */
export function titleOf(list: ListId, projects: ProjectChoice[]) {
  switch (list.kind) {
    case "project":
      return projects.find(({ id }) => id === list.id)?.name ?? "";
    case "board":
      return projects.flatMap(({ boards }) => boards).find(({ id }) => id === list.id)?.name ?? "";
    default:
      return OWN_LISTS.find(([, , { kind }]) => kind === list.kind)![1];
  }
}

interface Props {
  current: ListId;
  /** Those the user has chosen. */
  projects: ProjectChoice[];
  states: [ListId, ListState][];
  /** Lies on top of the list, because the window is small. */
  isOverlay: boolean;
}

export function Sidebar({ current, projects, states, isOverlay }: Props) {
  const { shell } = useActions();
  const nav = useRef<HTMLElement>(null);
  const stateByKey = new Map(states.map(([list, state]) => [listKey(list), state]));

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
      aria-current={listKey(list) === listKey(current) ? "page" : undefined}
      {...(action && tip(ACTIONS[action].name, action))}
      onClick={() => shell.showList(list)}
    >
      <span className="name">{name}</span>
      <StateIcon state={stateByKey.get(listKey(list))} />
    </button>
  );

  return (
    <>
      {isOverlay && <div className="sidebar-backdrop" onClick={shell.toggleSidebar} />}
      <nav ref={nav} className="sidebar" aria-label="Lists">
        <div className="window-buttons" data-tauri-drag-region />
        <div className="items">
          {OWN_LISTS.map(([action, name, list]) => (
            <Fragment key={action}>{item(list, name, action)}</Fragment>
          ))}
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
      </nav>
    </>
  );
}
