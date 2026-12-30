import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { readIssueRow } from "../backend";
import { ACTIONS, useActions, type Side } from "../shared/actions";
import { CloseIcon, PlusIcon } from "../shared/icons";
import { matchesKey } from "../shared/keys";
import { MenuItems } from "../shared/Menu";
import { useSaved } from "../shared/saved";
import { ActionButton, tip } from "../shared/Tooltip";
import { useDrag } from "../shared/useDrag";
import type { Route } from "./history";
import {
  closeOtherTabs,
  closeTab,
  dropOn,
  groupOf,
  groupsOf,
  has,
  join,
  lastIn,
  moveOn,
  separate,
  show,
  sideOf,
  type Tab,
  type Tabs,
} from "./tabs";
import "./TabBar.css";

interface Props {
  tabs: Tabs;
  /** The name of a list, once it is known. */
  nameOf: (route: Route) => string | undefined;
  onChange: (change: (tabs: Tabs) => Tabs) => void;
}

export function TabBar({ tabs, nameOf, onChange }: Props) {
  const { activeId } = tabs;
  const { isNarrow } = useActions().shell;
  const bar = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ id: number; anchor: { x: number; y: number } }>();
  /** It can land on one half of the window. */
  const [dragged, setDragged] = useState<{ id: number; name: string }>();
  const groups = groupsOf(tabs);

  useEffect(() => {
    bar.current
      ?.querySelector("[aria-selected=true]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, groups.length]);

  useDrag({
    area: bar,
    ghost,
    handle: "[data-tab]",
    findTarget: (x, y) => document.elementFromPoint(x, y)?.closest("[data-half]") ?? null,
    onStart(handle) {
      const id = Number(handle.getAttribute("data-tab"));
      // Two halves are together already, and a single tab has nothing to go next to.
      if (groups.length === 1 || groupOf(tabs, id).length > 1 || isNarrow()) return false;
      flushSync(() => setDragged({ id, name: handle.textContent ?? "" }));
      return true;
    },
    onEnd(target) {
      setDragged(undefined);
      const side = target?.getAttribute("data-half") as Side | undefined;
      // Meanwhile, the tab can have closed and the window can have become smaller.
      if (!side || !dragged || !has(tabs.all, dragged.id) || isNarrow()) return;
      onChange((tabs) => dropOn(tabs, dragged.id, side));
    },
  });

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

  function menuFor(id: number) {
    const items = [
      { name: ACTIONS.closeTab.name, run: () => onChange((tabs) => closeTab(tabs, id)) },
      { name: "Close other tabs", run: () => onChange((tabs) => closeOtherTabs(tabs, id)) },
    ];
    if (groupOf(tabs, id).length > 1) {
      items.push({
        name: ACTIONS.separate.name,
        run: () => onChange((tabs) => separate(tabs, id)),
      });
    } else if (id !== activeId && !isNarrow()) {
      items.push({
        name: ACTIONS.openBeside.name,
        // Like the key, it replaces the other half.
        run: () =>
          onChange((tabs) => {
            const isInRight = sideOf(tabs, tabs.activeId) === "right";
            return join(tabs, id, tabs.activeId, isInRight ? "left" : "right");
          }),
      });
    }
    return items;
  }

  return (
    <>
      {/* A click leaves the focus where the user is working. */}
      <div
        className="tab-bar"
        onMouseDown={(event) => event.preventDefault()}
        data-tauri-drag-region
      >
        <div
          ref={bar}
          className="tabs"
          role="tablist"
          aria-label="Tabs"
          onKeyDown={onKeyDown}
          data-tauri-drag-region
        >
          {groups.map((group) => {
            // The keys and the button to close belong to the half where the user was last.
            const { id } = lastIn(group);
            return (
              <TabButton
                key={group[0].id}
                id={id}
                isActive={has(group, activeId)}
                onShow={() => onChange((tabs) => show(tabs, id))}
                onClose={() => onChange((tabs) => closeTab(tabs, id))}
                onMenu={(anchor) => setMenu({ id, anchor })}
              >
                {group.map((tab) => (
                  <TabName key={tab.id} tab={tab} name={nameOf(tab.history.route)} />
                ))}
              </TabButton>
            );
          })}
        </div>
        <ActionButton action="newTab">
          <PlusIcon />
        </ActionButton>
        {menu && has(tabs.all, menu.id) && (
          <MenuItems
            name="the tab"
            anchor={menu.anchor}
            items={menuFor(menu.id)}
            onClose={() => setMenu(undefined)}
          />
        )}
        {dragged && (
          <div ref={ghost} className="tab-ghost ghost">
            {dragged.name}
          </div>
        )}
      </div>
      {dragged && !isNarrow() && (
        <div className="drop-halves">
          <div data-half="left" />
          <div data-half="right" />
        </div>
      )}
    </>
  );
}

interface TabProps {
  /** Of the half where the user was last. */
  id: number;
  isActive: boolean;
  onShow: () => void;
  onClose: () => void;
  onMenu: (point: { x: number; y: number }) => void;
  children: ReactNode;
}

function TabButton({ id, isActive, onShow, onClose, onMenu, children }: TabProps) {
  return (
    <div
      className="tab"
      role="presentation"
      data-tab={id}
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
        onClick={onShow}
      >
        {children}
      </button>
      <button
        type="button"
        id={`close-${id}`}
        className="icon-button"
        aria-label="Close"
        aria-labelledby={`close-${id} ${nameId(id)}`}
        tabIndex={-1}
        {...tip(ACTIONS.closeTab.name, isActive ? "closeTab" : undefined)}
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

const nameId = (id: number) => `tab-${id}`;

/** What one tab or one of the two halves shows. */
function TabName({ tab, name = "List" }: { tab: Tab; name: string | undefined }) {
  const { place, issue } = tab.history.route;
  if (!place && issue) return <IssueName id={nameId(tab.id)} issue={issue} />;
  return (
    <span id={nameId(tab.id)} className="name" {...tip(name)}>
      {name}
    </span>
  );
}

function IssueName({ id, issue }: { id: string; issue: NonNullable<Route["issue"]> }) {
  const { value } = useSaved({
    key: issue.id,
    read: () => readIssueRow(issue.id),
    isAffected: ({ issues }) => issues.includes(issue.id),
  });
  const { leaveGoneIssue } = useActions().shell;
  const isGone = value === null;
  useEffect(() => {
    if (isGone) leaveGoneIssue(issue.id);
  }, [isGone, issue.id, leaveGoneIssue]);

  const { key, summary } = value ?? issue.known ?? { key: "Issue", summary: "" };
  return (
    <span id={id} className="name" {...tip(`${key} ${summary}`)}>
      <span className="muted">{key}</span> {summary}
    </span>
  );
}
