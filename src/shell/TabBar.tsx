import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { readIssueRow } from "../backend";
import { ACTIONS, useActions } from "../shared/actions";
import { CloseIcon, PlusIcon } from "../shared/icons";
import { matchesKey } from "../shared/keys";
import { MenuItems } from "../shared/Menu";
import { useSaved } from "../shared/saved";
import { ActionButton, tip } from "../shared/Tooltip";
import type { Route } from "./history";
import { closeOtherTabs, closeTab, moveOn, type Tabs } from "./tabs";
import "./TabBar.css";

interface Props {
  tabs: Tabs;
  /** The name of a list, once it is known. */
  nameOf: (route: Route) => string | undefined;
  onChange: (change: (tabs: Tabs) => Tabs) => void;
}

export function TabBar({ tabs: { all, activeId }, nameOf, onChange }: Props) {
  const bar = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ id: number; anchor: { x: number; y: number } }>();
  const close = (id: number) => onChange((tabs) => closeTab(tabs, id));

  useEffect(() => {
    bar.current
      ?.querySelector("[aria-selected=true]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, all.length]);

  function onKeyDown(event: KeyboardEvent) {
    const step = matchesKey(event, "ArrowRight")
      ? 1
      : matchesKey(event, "ArrowLeft")
        ? -1
        : undefined;
    if (!step) return;
    event.preventDefault();
    // Otherwise, the list would move as well.
    event.stopPropagation();
    onChange((tabs) => moveOn(tabs, step));
    bar.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
  }

  return (
    // A click leaves the focus where the user is working.
    <div className="tab-bar" onMouseDown={(event) => event.preventDefault()} data-tauri-drag-region>
      <div
        ref={bar}
        className="tabs"
        role="tablist"
        aria-label="Tabs"
        onKeyDown={onKeyDown}
        data-tauri-drag-region
      >
        {all.map(({ id, history: { route } }) => {
          const props = {
            isActive: id === activeId,
            onShow: () => onChange((tabs) => ({ ...tabs, activeId: id })),
            onClose: () => close(id),
            onMenu: (anchor: { x: number; y: number }) => setMenu({ id, anchor }),
          };
          return route.issue && !route.place ? (
            <IssueTab key={id} {...props} issue={route.issue} />
          ) : (
            <Tab key={id} {...props} name={nameOf(route) ?? "List"} />
          );
        })}
      </div>
      <ActionButton action="newTab">
        <PlusIcon />
      </ActionButton>
      {menu && (
        <MenuItems
          name="the tab"
          anchor={menu.anchor}
          items={[
            { name: ACTIONS.closeTab.name, run: () => close(menu.id) },
            {
              name: "Close other tabs",
              run: () => onChange((tabs) => closeOtherTabs(tabs, menu.id)),
            },
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
    </div>
  );
}

interface TabProps {
  isActive: boolean;
  onShow: () => void;
  onClose: () => void;
  onMenu: (point: { x: number; y: number }) => void;
}

function IssueTab({
  issue: { id, known },
  ...props
}: TabProps & { issue: NonNullable<Route["issue"]> }) {
  const { value } = useSaved({
    key: id,
    read: () => readIssueRow(id),
    isAffected: ({ issues }) => issues.includes(id),
  });
  const { leaveGoneIssue } = useActions().shell;
  const isGone = value === null;
  useEffect(() => {
    if (isGone) leaveGoneIssue(id);
  }, [isGone, id, leaveGoneIssue]);

  const issue = value ?? known;
  if (!issue) return <Tab {...props} name="Issue" />;
  return (
    <Tab {...props} name={`${issue.key} ${issue.summary}`}>
      <span className="muted">{issue.key}</span> {issue.summary}
    </Tab>
  );
}

function Tab(props: TabProps & { name: string; children?: ReactNode }) {
  const { name, isActive, onShow, onClose, onMenu, children = name } = props;
  return (
    <div
      className="tab"
      role="presentation"
      data-active={isActive || undefined}
      onAuxClick={(event) => event.button === 1 && onClose()}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      <button
        type="button"
        role="tab"
        aria-selected={isActive}
        tabIndex={isActive ? 0 : -1}
        {...tip(name)}
        onClick={onShow}
      >
        <span className="name">{children}</span>
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={`Close ${name}`}
        tabIndex={-1}
        {...tip(ACTIONS.closeTab.name, isActive ? "closeTab" : undefined)}
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
