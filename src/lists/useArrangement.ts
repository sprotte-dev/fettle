import { use, useMemo, useState } from "react";
import { listPriorities, type ListId, type SavedFilter } from "../backend";
import { listKey, MemoryContext, useSaved, useUnchanged } from "../shared/saved";
import { defaultArrangement, type Arrangement, type Rank } from "./arrange";
import { rankStatuses, type StatusOrder } from "./statusOrder";

/**
 * How the user has sorted and grouped the list, also after a restart. A saved filter has its own,
 * which only changes when the user saves it again.
 */
export function useArrangement(list: ListId, savedFilter: SavedFilter | undefined) {
  const memory = use(MemoryContext);
  const key = `arrangement:${listKey(list)}`;
  const [arrangement, setArrangement] = useState<Arrangement>(() => {
    if (savedFilter?.view.arrangement) return savedFilter.view.arrangement;
    const saved = memory.stored(key);
    return saved ? JSON.parse(saved) : defaultArrangement(list);
  });

  function change(next: Arrangement) {
    if (!savedFilter) memory.store(key, JSON.stringify(next));
    setArrangement(next);
  }
  return [arrangement, change] as const;
}

/** Missing while anything is read. A list sorted without it would move right after. */
export function useRank(statusOrder: StatusOrder | undefined): Rank | undefined {
  const { value: priorities, error } = useSaved({
    key: "priorities",
    read: listPriorities,
    // They are loaded together with the projects.
    isAffected: (changed) => changed.projects,
  });
  const known = useUnchanged(priorities);
  return useMemo(() => {
    if (!statusOrder || (known === undefined && error === undefined)) return;
    const ranks = new Map(known?.map(({ id }, index) => [id, index]));
    // Jira numbers its own priorities from the highest to the lowest.
    return {
      priority: ({ id }) => ranks.get(id) ?? Number(id),
      ...rankStatuses(statusOrder),
    };
  }, [known, error, statusOrder]);
}
