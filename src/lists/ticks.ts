// The issues of a list that the user has ticked, to change them together. In the window, they are
// called selected. In the code, that is the one issue with the focus.
import type { Issue } from "../backend";

type IssuesById = ReadonlyMap<string, Issue>;

export interface Ticks {
  /** By ID, as they were when the user ticked them. */
  issues: IssuesById;
  /** The IDs of those that the user has changed since then. */
  changed: ReadonlySet<string>;
  /** The range that the next step with Shift extends, and what was ticked before it. */
  range?: { from: string; to: string; before: IssuesById };
}

export const NO_TICKS: Ticks = { issues: new Map(), changed: new Set() };

const withIssues = (ticked: IssuesById, issues: Issue[]) =>
  new Map([...ticked, ...issues.map((issue) => [issue.id, issue] as const)]);

/** Ticks an issue or takes the tick away. The next range starts there. */
export function toggle({ issues, changed }: Ticks, issue: Issue): Ticks {
  const ticked = new Map(issues);
  if (!ticked.delete(issue.id)) ticked.set(issue.id, issue);
  const others = changed.has(issue.id)
    ? new Set([...changed].filter((id) => id !== issue.id))
    : changed;
  return {
    issues: ticked,
    changed: others,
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

export function noteChanges(ticks: Ticks, ids: string[]): Ticks {
  const { issues, changed } = ticks;
  const isNew = (id: string) => issues.has(id) && !changed.has(id);
  return ids.some(isNew)
    ? { ...ticks, changed: new Set([...changed, ...ids.filter(isNew)]) }
    : ticks;
}

/** After the user has changed what the list shows, its hidden issues are hidden on purpose. */
export function forgetHidden(ticks: Ticks, all: Issue[], visible: Issue[]): Ticks {
  const isVisible = new Set(visible.map(({ id }) => id));
  const hidden = new Set(all.flatMap(({ id }) => (isVisible.has(id) ? [] : [id])));
  const changed = [...ticks.changed].filter((id) => !hidden.has(id));
  return changed.length === ticks.changed.size ? ticks : { ...ticks, changed: new Set(changed) };
}

export interface Parts {
  /** What a change is for: everything ticked that is in sight or has left it because of the user. */
  active: Issue[];
  /** Those of them that are not in sight any more. */
  away: Issue[];
  /** Hidden by a filter or in a collapsed group. They stay as they are. */
  hidden: Issue[];
}

/**
 * An issue that someone else has taken out of the list is in none of them. `fresh` has what the list
 * does not have any more.
 */
export function partsOf(
  { issues, changed }: Ticks,
  all: Issue[],
  visible: Issue[],
  fresh: Issue[] = [],
): Parts {
  const parts: Parts = { active: [], away: [], hidden: [] };
  if (issues.size === 0) return parts;
  parts.active = visible.filter(({ id }) => issues.has(id));
  const isVisible = new Set(parts.active.map(({ id }) => id));
  const inList = new Map(all.map((issue) => [issue.id, issue]));
  for (const [id, issue] of issues) {
    if (isVisible.has(id)) continue;
    const findFresh = () => fresh.find((other) => other.id === id);
    if (changed.has(id)) parts.away.push(inList.get(id) ?? findFresh() ?? issue);
    else if (inList.has(id)) parts.hidden.push(inList.get(id)!);
  }
  parts.active.push(...parts.away);
  return parts;
}
