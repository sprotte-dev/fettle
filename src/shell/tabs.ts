// Several histories, of which one is on the screen, or two side by side.
import type { Issue } from "../backend";
import type { Side } from "../shared/actions";
import {
  clean,
  freshly,
  go,
  isSamePlace,
  MINE,
  replace,
  startAt,
  withoutIssue,
  type History,
  type OpenIssue,
  type Route,
} from "./history";

export interface Tab {
  id: number;
  history: History;
  /** Whether it shares the window with the next one, which is on its right. The bar shows them as one. */
  split?: Split;
}

interface Split {
  /** How much of the width the left one has, from 0 to 1. */
  share: number;
  /** Where the user was last. */
  isInRight: boolean;
  /**
   * The one that came later when both show the same. It waits until one of them shows something else,
   * and can still show an issue while only its list waits.
   */
  waiting?: Partial<Record<Part, Side>>;
}

type Part = keyof typeof isShared;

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

export const tabOf = ({ all }: Tabs, id: number) => all.find((tab) => tab.id === id)!;

/** What the user sees as tabs: each has one of them, or the two halves of a split view. */
export function groupsOf({ all }: Tabs): Tab[][] {
  const groups: Tab[][] = [];
  for (let start = 0; start < all.length; start += groups.at(-1)!.length) {
    groups.push(all.slice(start, start + (all[start].split ? 2 : 1)));
  }
  return groups;
}

export const has = (tabs: Tab[], id: number) => tabs.some((tab) => tab.id === id);

/** Empty when the tab has closed. */
export const groupOf = (tabs: Tabs, id: number) =>
  groupsOf(tabs).find((group) => has(group, id)) ?? [];

export const sideOf = (tabs: Tabs, id: number): Side =>
  groupOf(tabs, id)[1]?.id === id ? "right" : "left";

export const otherHalf = (tabs: Tabs, id: number): Tab | undefined =>
  groupOf(tabs, id).find((tab) => tab.id !== id);

/** The one where the user was last. */
export const lastIn = ([left, right]: Tab[]) => (left.split?.isInRight ? right : left);

const changeTab = (tabs: Tabs, id: number, change: (tab: Tab) => Tab): Tabs => ({
  ...tabs,
  all: tabs.all.map((tab) => (tab.id === id ? change(tab) : tab)),
});

/** Changes how the two halves of a split view go together. */
const changeSplit = (tabs: Tabs, id: number, change: Partial<Split>): Tabs =>
  changeTab(tabs, groupOf(tabs, id)[0].id, ({ split, ...tab }) => ({
    ...tab,
    split: split && { ...split, ...change },
  }));

export const show = (tabs: Tabs, id: number): Tabs => ({
  ...changeSplit(tabs, id, { isInRight: sideOf(tabs, id) === "right" }),
  activeId: id,
});

export const setShare = (tabs: Tabs, id: number, share: number) => changeSplit(tabs, id, { share });

/** Changes what the tab shows. */
export const inTab = (tabs: Tabs, id: number, change: (history: History) => History): Tabs =>
  changeTab(tabs, id, (tab) => ({ ...tab, history: change(tab.history) }));

/** An answer of Jira can arrive after its tab has closed. */
const stillOpen = (tabs: Tabs, id: number) => (has(tabs.all, id) ? id : tabs.activeId);

/** Like `inTab`, but goes to the other half when that one shows it already. */
export function visit(tabs: Tabs, from: number, change: (history: History) => History): Tabs {
  const id = stillOpen(tabs, from);
  const next = inTab(tabs, id, change);
  const other = otherHalf(tabs, id);
  const { route } = tabOf(next, id).history;
  const part = route.issue ? "issue" : "list";
  const isThere =
    other && isShared[part](other.history.route, route) && !isWaiting(tabs, other.id, part);
  return isThere ? show(inTab(tabs, other.id, change), other.id) : next;
}

const hasSameIssue = (a: Route, b: Route) => a.issue !== undefined && a.issue.id === b.issue?.id;

/** The two halves share the text that is not sent yet and the place in the list, so only one can have them. */
const isShared = {
  issue: hasSameIssue,
  list: (a: Route, b: Route) => a.place !== undefined && isSamePlace(a, b),
};

/** Whether the other half already shows this part of what it has. */
export const isWaiting = (tabs: Tabs, id: number, part: Part) =>
  groupOf(tabs, id)[0]?.split?.waiting?.[part] === sideOf(tabs, id);

/** Decides which half waits when a change makes both show the same. */
export function settleHalves(before: Tabs, after: Tabs): Tabs {
  const isNew = (tab: Tab) => !before.all.some(({ history }) => history === tab.history);
  return groupsOf(after).reduce((tabs, [left, right]) => {
    if (!left.split) return tabs;
    // Without a change, they have only come together now.
    const later = isNew(left) || (!isNew(right) && right.id === after.activeId) ? "left" : "right";
    const { waiting = {} } = left.split;
    const settle = (part: Part) =>
      isShared[part](left.history.route, right.history.route)
        ? (waiting[part] ?? later)
        : undefined;
    const settled = { issue: settle("issue"), list: settle("list") };
    const isSettled = settled.issue === waiting.issue && settled.list === waiting.list;
    return isSettled ? tabs : changeSplit(tabs, left.id, { waiting: settled });
  }, after);
}

/** Leaves out what is gone, see `clean`. */
export function cleanTabs(tabs: Tabs, settle: (route: Route) => Route): Tabs {
  const all = tabs.all.map((tab) => {
    const history = clean(tab.history, settle);
    return history === tab.history ? tab : { ...tab, history };
  });
  return all.every((tab, index) => tab === tabs.all[index]) ? tabs : { ...tabs, all };
}

/** Changes what the tabs show and have shown. `change` returns the same route when it stays. */
export function changeRoutes(tabs: Tabs, change: (route: Route) => Route): Tabs {
  const all = tabs.all.map((tab) => {
    const { route, past, future } = tab.history;
    if ([route, ...past, ...future].every((route) => change(route) === route)) return tab;
    return {
      ...tab,
      history: { route: change(route), past: past.map(change), future: future.map(change) },
    };
  });
  return { ...tabs, all };
}

/** Opens another tab behind the current one. */
export const addTab = ({ all, nextId: id, ...tabs }: Tabs, route: Route): Tabs => ({
  ...tabs,
  all: [...all, { id, history: startAt(route) }],
  nextId: id + 1,
});

/**
 * Goes to the tab that shows the same already, or else opens one without leaving the current one. A
 * list can also be in both. A half that waits does not show it.
 */
export function openInTab(tabs: Tabs, route: Route): Tabs {
  const shown = tabs.all.find(
    ({ id, history }) =>
      (id !== tabs.activeId || !route.place) &&
      isSamePlace(history.route, route) &&
      !isWaiting(tabs, id, route.place ? "list" : "issue"),
  );
  if (!shown) return addTab(tabs, route);
  return toComment(show(tabs, shown.id), shown.id, route);
}

/** Without a comment, the tab stays where the user has left it. */
const toComment = (tabs: Tabs, id: number, route: Route) =>
  route.issue?.comment
    ? inTab(tabs, id, (history) => replace(history, { ...history.route, issue: route.issue }))
    : tabs;

/** An issue without a list. */
export const alone = (issue: Issue, commentId?: string): Route => ({
  issue: freshly(issue, commentId),
});

/** Shows it next to the tab with this ID, in the other half if there is one. */
export function openBeside(tabs: Tabs, from: number, route: Route): Tabs {
  const id = stillOpen(tabs, from);
  // An issue leaves the list that it was open next to.
  const left = hasSameIssue(tabOf(tabs, id).history.route, route)
    ? inTab(tabs, id, (history) => go(history, withoutIssue(history.route)))
    : tabs;
  const other = otherHalf(left, id);
  if (other && hasSameIssue(other.history.route, route)) return toComment(left, other.id, route);
  if (other) return inTab(left, other.id, (history) => go(history, route));
  const existing = left.all.find(
    (tab) => isSamePlace(tab.history.route, route) && !otherHalf(left, tab.id),
  );
  if (existing) return toComment(join(left, existing.id, id, "right"), existing.id, route);
  return join(addTab(left, route), left.nextId, id, "right");
}

/** Moves the tab next to another one. What either had next to it becomes a tab of its own. */
export function join(tabs: Tabs, id: number, keptId: number, side: Side): Tabs {
  const apart = separate(separate(tabs, id), keptId);
  const { all, ...rest } = apart;
  const moved = tabOf(apart, id);
  const others = all.filter((tab) => tab.id !== id);
  const at = others.findIndex((tab) => tab.id === keptId);
  const [left, right] = side === "left" ? [moved, others[at]] : [others[at], moved];
  const joined: Tab = { ...left, split: { share: 0.5, isInRight: right.id === tabs.activeId } };
  return { ...rest, all: [...others.slice(0, at), joined, right, ...others.slice(at + 1)] };
}

/** The user drops the tab on one half of the window. */
export function dropOn(tabs: Tabs, id: number, side: Side): Tabs {
  const groups = groupsOf(tabs);
  const shown = groups.findIndex((group) => has(group, tabs.activeId));
  // The one on the screen goes next to its neighbour.
  const target = id === tabs.activeId ? (groups[shown - 1] ?? groups[shown + 1]) : groups[shown];
  const kept = side === "left" ? target.at(-1)! : target[0];
  return show(join(tabs, id, kept.id, side), id);
}

/** Both halves become tabs. */
export const separate = (tabs: Tabs, id: number): Tabs =>
  changeTab(tabs, groupOf(tabs, id)[0].id, ({ split, ...tab }) => tab);

/** Only one half when there are two. The last tab stays. */
export function closeTab(tabs: Tabs, id: number): Tabs {
  if (tabs.all.length === 1 || !has(tabs.all, id)) return tabs;
  const groups = groupsOf(tabs);
  const index = groups.findIndex((group) => has(group, id));
  const next = otherHalf(tabs, id) ?? lastIn(groups[index + 1] ?? groups[index - 1]);
  const { all, ...rest } = separate(tabs, id);
  const left = { ...rest, all: all.filter((tab) => tab.id !== id) };
  return id === tabs.activeId ? show(left, next.id) : left;
}

/** Unless the tab itself has closed meanwhile. */
export function closeOtherTabs(tabs: Tabs, id: number): Tabs {
  const all = groupsOf(tabs).find((group) => has(group, id));
  return all ? { ...tabs, all, activeId: lastIn(all).id } : tabs;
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
export function moveOn(tabs: Tabs, step: 1 | -1): Tabs {
  const groups = groupsOf(tabs);
  const index = groups.findIndex((group) => has(group, tabs.activeId));
  return show(tabs, lastIn(groups.at((index + step) % groups.length)!).id);
}

/** What a restart brings back. */
interface SavedTabs {
  /** An issue opens at its top. */
  routes: (Omit<Route, "issue"> & { issue?: Omit<OpenIssue, "spot"> })[];
  /** By the index of the left one. */
  splits: Record<number, Split>;
  active: number;
}

/** A single tab is no reason to skip the page that Fettle starts with. */
export function saveTabs({ all, activeId }: Tabs) {
  if (all.length < 2) return "";
  const saved: SavedTabs = {
    routes: all.map(({ history: { route } }) => ({
      place: route.place,
      filterId: route.filterId,
      issue: route.issue && { id: route.issue.id, isFull: route.issue.isFull },
    })),
    splits: Object.fromEntries(all.flatMap(({ split }, index) => (split ? [[index, split]] : []))),
    active: all.findIndex(({ id }) => id === activeId),
  };
  return JSON.stringify(saved);
}

/** What a restart brings back when nothing of the last time should return. */
export const savedMine = JSON.stringify({ routes: [{ place: MINE }], active: 0 });

const isRoute = ({ place, issue }: SavedTabs["routes"][number]) =>
  (place ? typeof place.kind === "string" : issue) && (!issue || typeof issue.id === "string");

/** Nothing when another version has saved them in its own way. */
export function savedTabs(saved: string | null): Tabs | undefined {
  if (!saved) return;
  try {
    const { routes, splits = {}, active }: SavedTabs = JSON.parse(saved);
    if (!routes.every(isRoute)) return;
    const { all, ...tabs } = tabsWith(
      routes.map((route) => ({ ...route, issue: route.issue && { ...route.issue, spot: {} } })),
      active,
    );
    const restored = { ...tabs, all: all.map((tab, index) => ({ ...tab, split: splits[index] })) };
    return settleHalves(restored, restored);
  } catch {
    return;
  }
}
