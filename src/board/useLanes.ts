import { useMemo } from "react";
import type { Issue, ListField, ListId, Swimlanes } from "../backend";
import { isLaneGrouping, type LaneGrouping, type Rank } from "../lists/arrange";
import { useCollapsed } from "../lists/useCollapsed";
import { listKey, useStored } from "../shared/saved";
import type { FilledColumn } from "./columns";
import { fillLanes, knownGrouping, stackLanes } from "./lanes";

interface Content {
  swimlanes: Swimlanes | null | undefined;
  issues: Issue[];
  rank: Rank;
  fields: ListField[];
}

/** The lanes of a board. What the user has chosen for them stays, also after a restart. */
export function useLanes(
  list: ListId,
  columns: FilledColumn[],
  { swimlanes, issues, rank, fields }: Content,
) {
  const [chosen, store] = useStored(`lanes:${listKey(list)}`);
  const by = knownGrouping(isLaneGrouping(chosen) ? chosen : "jira", { swimlanes, fields });
  const [collapsed, setCollapsed] = useCollapsed(list, by);
  const lanes = useMemo(
    () => fillLanes(columns, by, { swimlanes, issues, rank, fields }),
    [columns, by, swimlanes, issues, rank, fields],
  );
  const openLanes = useMemo(
    () => lanes.filter(({ key }) => !collapsed.includes(key)),
    [lanes, collapsed],
  );
  /** With the cards that the keys reach, from top to bottom. */
  const reachable = useMemo(
    () => (lanes.length > 0 ? stackLanes(columns, openLanes) : columns),
    [lanes, columns, openLanes],
  );
  return {
    by,
    choose: (by: LaneGrouping) => store(by),
    lanes,
    openLanes,
    reachable,
    collapsed,
    toggle(key: string) {
      if (collapsed.includes(key)) setCollapsed(collapsed.filter((other) => other !== key));
      else setCollapsed([...collapsed, key]);
    },
    expandAll: () => setCollapsed([]),
  };
}
