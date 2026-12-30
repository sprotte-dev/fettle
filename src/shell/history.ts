// Where the user is, and how to get back to where they were.
import type { Issue } from "../backend";
import { listKey } from "../shared/saved";
import type { Place } from "./Sidebar";

export interface Route {
  place: Place;
  /** The saved filter through which the user looks at it. */
  filterId?: number;
  /** Another number for every visit to a saved filter, which then starts as it was saved. */
  visit?: number;
  issue?: OpenIssue;
}

interface OpenIssue {
  id: string;
  /** What the list or the search knew about it, so that it is there at once. */
  known?: Issue;
  /** Whether it covers the list. It always does in a small window. */
  isFull?: boolean;
  /** Where its page starts. Every request is another object. */
  comment?: { id: string };
  spot: Spot;
}

/** Where the user has scrolled to. It changes without rendering anything. */
export interface Spot {
  top?: number;
}

export interface History {
  route: Route;
  /** The latest one is the last one. */
  past: Route[];
  /** The next one is the last one. */
  future: Route[];
}

const LONGEST = 50;

export const startAt = (route: Route): History => ({ route, past: [], future: [] });

/** Goes on to something else, from where the user can come back. */
export function go(history: History, route: Route): History {
  if (isSame(history.route, route)) return replace(history, route);
  return { route, past: [...history.past, history.route].slice(-LONGEST), future: [] };
}

/** Changes what is on the screen without a way back. */
export const replace = (history: History, route: Route): History => ({ ...history, route });

export function goBack({ route, past, future }: History): History {
  const last = past.at(-1);
  if (!last) return { route, past, future };
  return { route: revisit(last), past: past.slice(0, -1), future: [...future, route] };
}

export function goForward({ route, past, future }: History): History {
  const next = future.at(-1);
  if (!next) return { route, past, future };
  return { route: revisit(next), past: [...past, route], future: future.slice(0, -1) };
}

/** Opens the issue next to the list or board, or instead of the one that is open there. */
export function openIssue(
  history: History,
  issue: Issue,
  { commentId, isFull, isPassing }: { commentId?: string; isFull?: boolean; isPassing: boolean },
): History {
  const { route } = history;
  const open = route.issue;
  const isSame = open?.id === issue.id;
  const next: Route = {
    ...route,
    issue: {
      id: issue.id,
      known: issue,
      isFull: isFull ?? open?.isFull,
      comment: commentId === undefined ? (isSame ? open.comment : undefined) : { id: commentId },
      spot: isSame ? open.spot : {},
    },
  };
  // Otherwise, moving through a list would fill the way back with everything on the way.
  return isPassing && open ? replace(history, next) : go(history, next);
}

/** The issue no longer covers the list. */
export const besideList = (route: Route): Route =>
  route.issue ? { ...route, issue: { ...route.issue, isFull: false } } : route;

export const withoutIssue = (route: Route): Route => ({ ...route, issue: undefined });

/** The user has seen the comment and may have scrolled on since then. */
function revisit(route: Route): Route {
  const { issue } = route;
  if (issue?.spot.top === undefined) return route;
  return { ...route, issue: { ...issue, comment: undefined } };
}

const isSame = (a: Route, b: Route) =>
  listKey(a.place) === listKey(b.place) && a.filterId === b.filterId && a.issue?.id === b.issue?.id;
