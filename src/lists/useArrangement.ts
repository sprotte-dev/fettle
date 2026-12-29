import { use, useMemo, useState } from "react";
import { listPriorities, type ListId, type SavedFilter } from "../backend";
import { listKey, MemoryContext, useSaved } from "../shared/saved";
import { defaultArrangement, type Arrangement, type Rank } from "./arrange";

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

/** Missing while the priorities are read. A list sorted without them would move right after. */
export function useRank(): Rank | undefined {
  const { value: priorities, error } = useSaved({
    key: "priorities",
    read: listPriorities,
    // They are loaded together with the projects.
    isAffected: (changed) => changed.projects,
  });
  // They are read again after every edit, and a new rank sorts every list again.
  const ids = priorities?.map(({ id }) => id).join(" ");
  return useMemo(() => {
    if (ids === undefined && error === undefined) return;
    const ranks = new Map(ids?.split(" ").map((id, index) => [id, index]));
    // Jira numbers its own priorities from the highest to the lowest.
    return ({ id }) => ranks.get(id) ?? Number(id);
  }, [ids, error]);
}
