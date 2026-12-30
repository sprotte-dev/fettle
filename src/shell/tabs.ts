// Several histories side by side, of which one is on the screen.
import type { Issue } from "../backend";
import {
  clean,
  freshly,
  isSamePlace,
  replace,
  startAt,
  withoutIssue,
  type History,
  type Route,
} from "./history";

export interface Tab {
  id: number;
  history: History;
}

export interface Tabs {
  all: Tab[];
  activeId: number;
  /** Closed ones never give their number to another one. */
  nextId: number;
}

export function tabsWith(routes: Route[], active = 0): Tabs {
  const all = routes.map((route, id) => ({ id, history: startAt(route) }));
  return { all, activeId: all[active].id, nextId: all.length };
}

export const activeTab = ({ all, activeId }: Tabs) => all.find(({ id }) => id === activeId)!;

/** Changes what the tab on the screen shows. */
export const inActive = (tabs: Tabs, change: (history: History) => History): Tabs => ({
  ...tabs,
  all: tabs.all.map((tab) =>
    tab.id === tabs.activeId ? { ...tab, history: change(tab.history) } : tab,
  ),
});

/** Leaves out what is gone, see `clean`. */
export function cleanTabs(tabs: Tabs, settle: (route: Route) => Route): Tabs {
  const all = tabs.all.map((tab) => {
    const history = clean(tab.history, settle);
    return history === tab.history ? tab : { ...tab, history };
  });
  return all.every((tab, index) => tab === tabs.all[index]) ? tabs : { ...tabs, all };
}

/** Opens another tab. The current one stays on the screen unless `isActive`. */
export const addTab = (
  { all, activeId, nextId: id }: Tabs,
  route: Route,
  isActive: boolean,
): Tabs => ({
  all: [...all, { id, history: startAt(route) }],
  activeId: isActive ? id : activeId,
  nextId: id + 1,
});

/**
 * Goes to the tab that shows the same already, or else opens one without leaving the current one. A
 * list can also be in both.
 */
export function openInTab(tabs: Tabs, route: Route): Tabs {
  const shown = tabs.all.find(
    ({ id, history }) =>
      (id !== tabs.activeId || !route.place) && isSamePlace(history.route, route),
  );
  if (!shown) return addTab(tabs, route, false);
  const there = { ...tabs, activeId: shown.id };
  // Otherwise, it stays where the user has left it.
  return route.issue?.comment ? inActive(there, (history) => replace(history, route)) : there;
}

/** An issue without a list. */
export const alone = (issue: Issue, commentId?: string): Route => ({
  issue: freshly(issue, commentId),
});

/** The last tab stays. */
export function closeTab(tabs: Tabs, id: number): Tabs {
  const index = tabs.all.findIndex((tab) => tab.id === id);
  const all = tabs.all.filter((tab) => tab.id !== id);
  if (index < 0 || all.length === 0) return tabs;
  const activeId = id === tabs.activeId ? all[Math.min(index, all.length - 1)].id : tabs.activeId;
  return { ...tabs, all, activeId };
}

/** Unless the tab itself has closed meanwhile. */
export function closeOtherTabs(tabs: Tabs, id: number): Tabs {
  const all = tabs.all.filter((tab) => tab.id === id);
  return all.length > 0 ? { ...tabs, all, activeId: id } : tabs;
}

/** The issue is gone. A tab closes when it has nothing else to show. */
export function leaveGoneIssue(tabs: Tabs, issueId: string): Tabs {
  const isGone = ({ issue }: Route) => issue?.id === issueId;
  const left = tabs.all
    .filter(({ history: { route, past } }) => isGone(route) && !route.place && past.length === 0)
    .reduce((tabs, { id }) => closeTab(tabs, id), tabs);
  return cleanTabs(left, (route) => (isGone(route) ? withoutIssue(route) : route));
}

/** Goes `step` tabs to the right, and on at the other end. */
export function moveOn({ all, ...tabs }: Tabs, step: 1 | -1): Tabs {
  const index = all.findIndex(({ id }) => id === tabs.activeId);
  return { ...tabs, all, activeId: all.at((index + step) % all.length)!.id };
}

/** What a restart brings back. A single tab is no reason to skip the page that Fettle starts with. */
export function saveTabs({ all, activeId }: Tabs) {
  if (all.length < 2) return "";
  const routes = all.map(({ history: { route } }) => ({
    place: route.place,
    filterId: route.filterId,
    issue: route.issue && { id: route.issue.id, isFull: route.issue.isFull },
  }));
  return JSON.stringify({ routes, active: all.findIndex(({ id }) => id === activeId) });
}

const isRoute = ({ place, issue }: Route) =>
  (place ? typeof place.kind === "string" : issue) && (!issue || typeof issue.id === "string");

/** Nothing when another version has saved them in its own way. */
export function savedTabs(saved: string | null): Tabs | undefined {
  if (!saved) return;
  try {
    const { routes, active } = JSON.parse(saved) as { routes: Route[]; active: number };
    if (!routes.every(isRoute)) return;
    return tabsWith(
      routes.map((route) => ({ ...route, issue: route.issue && { ...route.issue, spot: {} } })),
      active,
    );
  } catch {
    return;
  }
}
