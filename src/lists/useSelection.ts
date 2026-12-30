import { useState } from "react";
import type { Issue } from "../backend";
import type { Move } from "../shared/actions";
import type { Filter } from "../shared/filter";
import { useRemembered } from "../shared/saved";
import type { Arrangement } from "./arrange";

/**
 * The selected issue of a list. It stays when others appear above it, and when it disappears, the
 * one that takes its place is next. When a filter hides it, the first one is. A new order starts with
 * its first issue, unless one is open. An issue that the user opens is selected as well.
 */
export function useSelection(
  key: string,
  ordered: Issue[],
  filter: Filter | undefined,
  arrangement: Arrangement,
  openId: string | undefined,
) {
  const [selection, setSelection] = useRemembered<{ id?: string; index: number }>(
    `selection:${key}`,
    { index: 0 },
  );
  const [followedId, setFollowedId] = useState<string>();
  const [appliedFilter, setAppliedFilter] = useState(filter);
  const [appliedArrangement, setAppliedArrangement] = useState(arrangement);
  const indexOf = (id: string | undefined) => ordered.findIndex((issue) => issue.id === id);

  let index = indexOf(selection.id);
  // Before the issues are loaded, there is nothing to select.
  if (openId !== followedId && ordered.length > 0) {
    setFollowedId(openId);
    if (openId !== undefined && indexOf(openId) >= 0) index = indexOf(openId);
  }
  if (filter !== appliedFilter) {
    setAppliedFilter(filter);
    if (index < 0) index = 0;
  }
  if (arrangement !== appliedArrangement) {
    setAppliedArrangement(arrangement);
    if (openId === undefined) index = 0;
  }
  if (index < 0) index = Math.min(selection.index, ordered.length - 1);
  const selected: Issue | undefined = ordered[index];
  if (selected && (selected.id !== selection.id || index !== selection.index)) {
    setSelection({ id: selected.id, index });
  }

  function move(to: Move): Issue | undefined {
    // The open issue can belong to another list. The next one is the selected one then.
    const isElsewhere = openId !== undefined && openId !== selected?.id;
    const targets: Record<Move, number> = {
      next: isElsewhere ? index : index + 1,
      previous: index - 1,
      first: 0,
      last: ordered.length - 1,
    };
    const target = Math.min(Math.max(targets[to], 0), ordered.length - 1);
    return select(target);
  }

  function select(index: number): Issue | undefined {
    const issue = ordered[index];
    if (issue) setSelection({ id: issue.id, index });
    return issue;
  }

  return { selected, move, select };
}
