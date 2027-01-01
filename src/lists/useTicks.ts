import { use, useEffect, useId, useMemo, useState } from "react";
import { readIssueRows, saveSelectedIssues, type Issue } from "../backend";
import { useActions, type Shell, type Ticked } from "../shared/actions";
import { MemoryContext, useEditing, useSaved, type Memory } from "../shared/saved";
import {
  extendTo,
  forgetHidden,
  noteChanges,
  NO_TICKS,
  partsOf,
  tickAll,
  tickTo,
  toggle,
  type Ticks,
} from "./ticks";

interface Options {
  /** All issues of the list, also those that the filter hides. */
  all: Issue[];
  /** Those that the keys reach, in their order. */
  visible: Issue[];
  /** The one with the focus. */
  focused: Issue | undefined;
  /** Whenever one of them changes, the user has chosen what to see. */
  shownBy: unknown[];
}

/** The ticked issues of a page. Another page starts without any. */
export function useTicks({ all, visible, focused, shownBy }: Options) {
  const [ticks, setTicks] = useState(NO_TICKS);
  const [applied, setApplied] = useState(shownBy);
  if (shownBy.some((value, index) => value !== applied[index])) {
    setApplied(shownBy);
    setTicks(forgetHidden(ticks, all, visible));
  }
  const away = useAway(ticks, all);
  const parts = useMemo(() => partsOf(ticks, all, visible, away), [ticks, all, visible, away]);
  const { active } = parts;
  const keep = (ids: string[]) => setTicks((ticks) => noteChanges(ticks, ids));
  // Also in the open issue. A hidden one stays hidden, or the next change would include it.
  useEditing((ids) => keep(ids.filter((id) => active.some((issue) => issue.id === id))));
  useStaySaved(ticks.changed);

  const ticked: Ticked | undefined =
    active.length > 0 ? { issues: active, has: ({ id }) => ticks.issues.has(id), keep } : undefined;
  return {
    ...parts,
    /** What the actions need to know. Missing when no change would be for a ticked issue. */
    ticked,
    keep,
    /** Also those that are hidden. */
    issues: ticks.issues,
    hasAny: active.length + parts.hidden.length > 0,
    toggle: (issue: Issue) => setTicks((ticks) => toggle(ticks, issue)),
    tickTo: (issue: Issue) => setTicks((ticks) => tickTo(ticks, visible, issue, focused)),
    /** Returns where the focus goes. */
    extend(step: 1 | -1) {
      if (!focused) return;
      const index = visible.indexOf(focused) + step;
      const to = visible[Math.min(Math.max(index, 0), visible.length - 1)];
      setTicks((ticks) => extendTo(ticks, visible, to, focused));
      return to;
    },
    tickAll: () => setTicks((ticks) => tickAll(ticks, visible)),
    clear: () => setTicks(NO_TICKS),
  };
}

const NONE: Issue[] = [];

/** As they are now. The list does not have them any more. */
function useAway({ changed, issues }: Ticks, all: Issue[]) {
  const ids = useMemo(() => {
    if (changed.size === 0) return [];
    const inList = new Set(all.map(({ id }) => id));
    return [...changed].filter((id) => issues.has(id) && !inList.has(id));
  }, [changed, issues, all]);
  const { value = NONE } = useSaved({
    key: ids.join(),
    read: async () => (ids.length > 0 ? readIssueRows(ids) : NONE),
    isAffected: (changed) => changed.issues.some((id) => ids.includes(id)),
  });
  return value;
}

/** Otherwise, the next sync would remove them as soon as no list has them any more. */
function useStaySaved(changed: ReadonlySet<string>) {
  const page = useId();
  const memory = use(MemoryContext);
  const { shell } = useActions();
  useEffect(() => keepSaved(memory, shell, page, [...changed]), [memory, shell, page, changed]);
  // Not for every new `changed`, or a sync could come while none of them is kept.
  useEffect(() => () => keepSaved(memory, shell, page, []), [memory, shell, page]);
}

function keepSaved(memory: Memory, shell: Shell, page: string, ids: string[]) {
  const { account, selected } = memory;
  if (ids.length > 0) selected.set(page, ids);
  else selected.delete(page);
  const all = [...selected.values()].flat();
  // The first time, this also lets go of what was selected when the app was closed.
  if (all.join() === memory.savedSelection) return;
  memory.savedSelection = all.join();
  shell.tell(saveSelectedIssues(account, all));
}
