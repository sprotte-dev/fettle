import { use, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { readIssueRows, saveSelectedIssues, type Issue } from "../backend";
import { useActions, type Shell, type Ticked } from "../shared/actions";
import { MemoryContext, useAccount, useEditing, useSaved, type Memory } from "../shared/saved";
import { keysText } from "../shared/text";
import {
  extendTo,
  forgetGone,
  forgetHidden,
  endChange,
  NO_TICKS,
  partsOf,
  settle,
  startChange,
  tickAll,
  tickTo,
  toggle,
  undoChange,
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
  /** See `partsOf`. */
  leavesLate: boolean;
}

/** The ticked issues of a page. Another page starts without any. */
export function useTicks({ all, visible, focused, shownBy, leavesLate }: Options) {
  const [ticks, setTicks] = useState(NO_TICKS);
  const [applied, setApplied] = useState(shownBy);
  let current = forgetGone(settle(ticks, all, visible), all, leavesLate);
  if (shownBy.some((value, index) => value !== applied[index])) {
    setApplied(shownBy);
    current = forgetHidden(current, all, visible);
  }
  if (current !== ticks) setTicks(current);
  const fresh = useAway(ticks, all);
  const parts = useMemo(
    () => partsOf(ticks, { all, visible, fresh, leavesLate }),
    [ticks, all, visible, fresh, leavesLate],
  );
  const { active } = parts;
  // Also in the open issue. A hidden one stays hidden, or the next change would include it.
  useEditing((edited) => {
    const ids = active.map(({ id }) => id).filter((id) => edited.includes(id));
    if (ids.length === 0) return () => {};
    setTicks((now) => startChange(now, ids));
    return (isSaved) =>
      setTicks((now) => (isSaved ? endChange(now, ids) : undoChange(now, ids, ticks)));
  });
  useStaySaved(ticks.changed);

  const latest = useRef(active);
  useLayoutEffect(() => {
    latest.current = active;
    // After another list has taken over, a picker that is still open must not save anything.
    return () => {
      latest.current = [];
    };
  }, [active]);
  function expectActive(ids: string[]) {
    const isActive = new Set(latest.current.map(({ id }) => id));
    const others = ids.filter((id) => !isActive.has(id));
    if (others.length === 0) return;
    const keys = keysText(others.map((id) => ticks.issues.get(id)?.key ?? id));
    throw `Nothing has changed: the list does not show ${keys} any more. Open this again.`;
  }

  const hasAny = active.length + parts.hidden.length > 0;
  const ticked: Ticked | undefined = hasAny
    ? { issues: active, has: ({ id }) => ticks.issues.has(id), expectActive }
    : undefined;
  return {
    ...parts,
    /** What the actions need to know. */
    ticked,
    /** Also those that are hidden. */
    issues: ticks.issues,
    hasAny,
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
  const account = useAccount();
  const ids = useMemo(() => {
    if (changed.size === 0) return [];
    const inList = new Set(all.map(({ id }) => id));
    return [...changed.keys()].filter((id) => issues.has(id) && !inList.has(id));
  }, [changed, issues, all]);
  const { value = NONE } = useSaved({
    key: ids.join(),
    read: async () => (ids.length > 0 ? readIssueRows(account, ids) : NONE),
    isAffected: (changed) => changed.issues.some((id) => ids.includes(id)),
  });
  return value;
}

/** Otherwise, the next sync would remove them as soon as no list has them any more. */
function useStaySaved(changed: Ticks["changed"]) {
  const page = useId();
  const memory = use(MemoryContext);
  const { shell } = useActions();
  useEffect(
    () => keepSaved(memory, shell, page, [...changed.keys()]),
    [memory, shell, page, changed],
  );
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
  const saving = saveSelectedIssues(account, all);
  shell.tell(saving);
  // The next change tries it again.
  saving.catch(() => (memory.savedSelection = undefined));
}
