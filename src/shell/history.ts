// Where the user is, and how to get back to where they were.
import type { Issue } from "../backend";
import { listKey } from "../shared/saved";
import type { Place } from "./Sidebar";

export interface Route {
  /** Missing for an issue that has a tab of its own. */
  place?: Place;
  /** The saved filter through which the user looks at it. */
  filterId?: number;
  /** Another number for every visit to a saved filter or a query, which then starts afresh. */
  visit?: number;
  issue?: OpenIssue;
}

export interface OpenIssue {
  id: string;
  /** What the list or the search knew about it, so that it is there at once. */
  known?: Issue;
  /** Whether it covers the list. It always does in a small window. */
  isFull?: boolean;
  /** Where its page starts. Every request is another object. */
  comment?: { id: string };
  spot: Spot;
  /** Whether the user has only come through it in a list. */
  isPassed?: boolean;
}

/** Where the user has scrolled to, from where the texts begin. It changes without rendering. */
export interface Spot {
  /** Missing until the page has been somewhere. Far above the texts for its very top. */
  top?: number;
  /** Whether the user has seen the older comments, which the issue does not come with. */
  hasOlder?: boolean;
  /** Whether the user has seen more than the latest changes. */
  hasOlderChanges?: boolean;
}

export interface History {
  route: Route;
  /** The latest one is the last one. */
  past: Route[];
  /** The next one is the last one. */
  future: Route[];
}

const LONGEST = 50;

/** Everyone has this list. */
export const MINE: Place = { kind: "mine" };

export const startAt = (route: Route): History => ({ route, past: [], future: [] });

/** Goes on to something else, from where the user can come back. */
export function go(history: History, route: Route): History {
  if (isSame(history.route, route)) return replace(history, route);
  return { route, past: [...history.past, history.route].slice(-LONGEST), future: [] };
}

/** Changes what is on the screen without a way back. */
export const replace = (history: History, route: Route): History =>
  withoutRepeats({ ...history, route });

/**
 * Leaves out what is gone. `settle` returns the same route when it is still there, and else what to
 * show instead if it is on the screen.
 */
export function clean(history: History, settle: (route: Route) => Route): History {
  const isThere = (route: Route) => settle(route) === route;
  const { route, past, future } = history;
  if ([route, ...past, ...future].every(isThere)) return history;
  return withoutRepeats({
    route: settle(route),
    past: past.filter(isThere),
    future: future.filter(isThere),
  });
}

/** Changes every route. `change` returns the same one when it stays. */
export function rewrite(history: History, change: (route: Route) => Route): History {
  const { route, past, future } = history;
  if ([route, ...past, ...future].every((route) => change(route) === route)) return history;
  return withoutRepeats({
    route: change(route),
    past: past.map(change),
    future: future.map(change),
  });
}

/** Otherwise, a step back or forward would seem to do nothing. */
function withoutRepeats({ route, past, future }: History): History {
  const differs = (other: Route, index: number, all: Route[]) =>
    !isSame(other, all[index + 1] ?? route);
  const last = past.at(-1);
  // Passing an opened issue again does not take it off the way back.
  if (route.issue && last?.issue && isSame(last, route) && !last.issue.isPassed) {
    route = { ...route, issue: { ...route.issue, isPassed: false } };
  }
  return { route, past: past.filter(differs), future: future.filter(differs) };
}

export function goBack({ route, past, future }: History): History {
  const last = past.at(-1);
  if (!last) return { route, past, future };
  return { route: last, past: past.slice(0, -1), future: [...future, route] };
}

export function goForward({ route, past, future }: History): History {
  const next = future.at(-1);
  if (!next) return { route, past, future };
  return { route: next, past: [...past, route], future: future.slice(0, -1) };
}

/** The page of the issue starts at the comment, or else at the top. */
export const freshly = (issue: Issue, commentId?: string): OpenIssue => ({
  id: issue.id,
  known: issue,
  comment: commentId === undefined ? undefined : { id: commentId },
  spot: {},
});

/** Opens the issue next to the list or board, or instead of the one that is open there. */
export function openIssue(
  history: History,
  issue: Issue,
  { commentId, isFull, isPassing }: { commentId?: string; isFull?: boolean; isPassing: boolean },
): History {
  const { route } = history;
  const open = route.issue;
  const isOpen = open?.id === issue.id;
  const next: Route = {
    ...route,
    issue: {
      ...freshly(issue, commentId),
      ...(isOpen && commentId === undefined && { comment: open.comment, spot: open.spot }),
      isFull: isFull ?? open?.isFull,
      isPassed: isPassing && (!isOpen || open.isPassed),
    },
  };
  // Otherwise, moving through a list would fill the way back with everything on the way.
  return isPassing && open?.isPassed && !isOpen
    ? replace({ ...history, future: [] }, next)
    : go(history, next);
}

/** The issue no longer covers the list. */
export const besideList = (route: Route): Route =>
  route.issue ? { ...route, issue: { ...route.issue, isFull: false } } : route;

/** What is left when the issue is closed or gone. */
export const withoutIssue = ({ issue, place = MINE, ...route }: Route): Route => ({
  ...route,
  place,
});

const isSame = (a: Route, b: Route) => isSamePlace(a, b) && a.issue?.id === b.issue?.id;

/** Whether both show the same list, whatever is open next to it, or else the same issue. */
export function isSamePlace(a: Route, b: Route) {
  if (!a.place || !b.place) return !a.place && !b.place && a.issue?.id === b.issue?.id;
  return listKey(a.place) === listKey(b.place) && a.filterId === b.filterId;
}
