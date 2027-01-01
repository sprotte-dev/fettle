// The issues of a list that the user has ticked, to change them together. In the window, they are
// called selected. In the code, that is the one issue with the focus.
import type { Issue } from "../backend";

type IssuesById = ReadonlyMap<string, Issue>;

/**
 * How far the last change of the user is. Until it is on the screen, it can take the issue out of
 * sight. What still is in sight after that only disappears because of someone else.
 */
type Progress = "saving" | "saved" | "settled";

export interface Ticks {
  /** By ID, as they were when the user ticked them. */
  issues: IssuesById;
  /** Those that the user has changed since then, by ID. */
  changed: ReadonlyMap<string, Progress>;
  /** The range that the next step with Shift extends, and what was ticked before it. */
  range?: { from: string; to: string; before: IssuesById };
}

export const NO_TICKS: Ticks = { issues: new Map(), changed: new Map() };

const withIssues = (ticked: IssuesById, issues: Issue[]) =>
  new Map([...ticked, ...issues.map((issue) => [issue.id, issue] as const)]);

/** Ticks an issue or takes the tick away. The next range starts there. */
export function toggle({ issues, changed }: Ticks, issue: Issue): Ticks {
  const ticked = new Map(issues);
  if (!ticked.delete(issue.id)) ticked.set(issue.id, issue);
  return {
    issues: ticked,
    changed: without(changed, (id) => id === issue.id),
    range: { from: issue.id, to: issue.id, before: ticked },
  };
}

/**
 * Ticks everything up to this issue. A range that was longer before gets shorter. It starts where the
 * last one did, or else at the issue with the focus.
 */
export function tickTo(ticks: Ticks, visible: Issue[], to: Issue, focused = to): Ticks {
  const indexOf = (id: string) => visible.findIndex((issue) => issue.id === id);
  const isGoingOn = ticks.range && indexOf(ticks.range.from) >= 0;
  const { from, before } = isGoingOn ? ticks.range! : { from: focused.id, before: ticks.issues };
  // Those out of sight are not part of the range, so it cannot drop them.
  const isVisible = new Set(visible.map(({ id }) => id));
  const others = [...ticks.issues.values()].filter(({ id }) => !isVisible.has(id));
  const [start, end] = [indexOf(from), indexOf(to.id)].sort((a, b) => a - b);
  return {
    issues: withIssues(before, [...others, ...visible.slice(Math.max(start, 0), end + 1)]),
    changed: ticks.changed,
    range: { from, to: to.id, before },
  };
}

/** Like `tickTo`, for a step with the keyboard. It only goes on where the last one has ended. */
export function extendTo(ticks: Ticks, visible: Issue[], to: Issue, focused: Issue): Ticks {
  const isGoingOn = ticks.range?.to === focused.id;
  return tickTo(isGoingOn ? ticks : { ...ticks, range: undefined }, visible, to, focused);
}

export const tickAll = ({ issues, changed }: Ticks, visible: Issue[]): Ticks => ({
  issues: withIssues(issues, visible),
  changed,
});

/** The same object when nothing is left out. */
function without(changed: Ticks["changed"], isLeftOut: (id: string) => boolean) {
  const left = [...changed].filter(([id]) => !isLeftOut(id));
  return left.length === changed.size ? changed : new Map(left);
}

const withProgress = (ticks: Ticks, ids: string[], progress: Progress): Ticks => ({
  ...ticks,
  changed: new Map([
    ...ticks.changed,
    ...ids.filter((id) => ticks.issues.has(id)).map((id) => [id, progress] as const),
  ]),
});

/** Before the user's change of these issues is saved. */
export const startChange = (ticks: Ticks, ids: string[]) => withProgress(ticks, ids, "saving");

/** When it is on the screen. `settle` comes next. */
export const endChange = (ticks: Ticks, ids: string[]) => withProgress(ticks, ids, "saved");

/** When it has failed. `before` is from the time before `startChange`. */
export function undoChange(ticks: Ticks, ids: string[], { changed }: Ticks): Ticks {
  const others = without(ticks.changed, (id) => ids.includes(id));
  return {
    ...ticks,
    changed: new Map([...others, ...without(changed, (id) => !ids.includes(id))]),
  };
}

/** Notes which issues are still in sight after the user's change. */
export function settle(ticks: Ticks, visible: Issue[]): Ticks {
  const settled = visible.filter(({ id }) => ticks.changed.get(id) === "saved");
  return settled.length > 0
    ? withProgress(
        ticks,
        settled.map(({ id }) => id),
        "settled",
      )
    : ticks;
}

/** After the user has changed what the list shows, its hidden issues are hidden on purpose. */
export function forgetHidden(ticks: Ticks, all: Issue[], visible: Issue[]): Ticks {
  const isVisible = new Set(visible.map(({ id }) => id));
  const hidden = new Set(all.flatMap(({ id }) => (isVisible.has(id) ? [] : [id])));
  return { ...ticks, changed: without(ticks.changed, (id) => hidden.has(id)) };
}

/** Whether the user's own change has taken an issue out of sight. */
const isAway = (progress: Progress | undefined, isListed: boolean, leavesLate: boolean) =>
  progress !== undefined && (progress !== "settled" || (leavesLate && !isListed));

/**
 * Without the issues that someone else has taken out of the list. Otherwise, they would be selected
 * again when they come back.
 */
export function forgetGone(ticks: Ticks, all: Issue[], leavesLate: boolean): Ticks {
  if (ticks.issues.size === 0) return ticks;
  const inList = new Set(all.map(({ id }) => id));
  const isLeft = (id: string) => inList.has(id) || isAway(ticks.changed.get(id), false, leavesLate);
  if ([...ticks.issues.keys()].every(isLeft)) return ticks;
  const left = (issues: IssuesById) => new Map([...issues].filter(([id]) => isLeft(id)));
  const { range } = ticks;
  return {
    issues: left(ticks.issues),
    changed: without(ticks.changed, (id) => !isLeft(id)),
    range: range && { ...range, before: left(range.before) },
  };
}

interface Shown {
  /** All issues of the list. */
  all: Issue[];
  visible: Issue[];
  /** What the list does not have any more. */
  fresh?: Issue[];
  /** Whether only a sync finds out that an issue does not belong to the list any more. */
  leavesLate?: boolean;
}

export interface Parts {
  /** What a change is for: everything ticked that is in sight or has left it because of the user. */
  active: Issue[];
  /** Those of them that are not in sight any more. */
  away: Issue[];
  /** Hidden by a filter or in a collapsed group. They stay as they are. */
  hidden: Issue[];
}

export function partsOf(
  { issues, changed }: Ticks,
  { all, visible, fresh = [], leavesLate = false }: Shown,
): Parts {
  const parts: Parts = { active: [], away: [], hidden: [] };
  if (issues.size === 0) return parts;
  parts.active = visible.filter(({ id }) => issues.has(id));
  const isVisible = new Set(parts.active.map(({ id }) => id));
  const inList = new Map(all.map((issue) => [issue.id, issue]));
  for (const [id, issue] of issues) {
    if (isVisible.has(id)) continue;
    const listed = inList.get(id);
    const isOwn = isAway(changed.get(id), listed !== undefined, leavesLate);
    if (isOwn) parts.away.push(listed ?? fresh.find((other) => other.id === id) ?? issue);
    else if (listed) parts.hidden.push(listed);
  }
  parts.active.push(...parts.away);
  return parts;
}
