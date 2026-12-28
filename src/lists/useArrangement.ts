import { useMemo, useState } from "react";
import { listPriorities, type ListId } from "../backend";
import { listKey, useSaved } from "../shared/saved";
import { defaultArrangement, type Arrangement, type Rank } from "./arrange";

/** How the user has sorted and grouped the list, also after a restart. */
export function useArrangement(list: ListId) {
  const key = `arrangement:${listKey(list)}`;
  const [arrangement, setArrangement] = useState<Arrangement>(() => {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : defaultArrangement(list);
  });

  function change(next: Arrangement) {
    localStorage.setItem(key, JSON.stringify(next));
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
  return useMemo(() => {
    if (!priorities && error === undefined) return;
    const ranks = new Map(priorities?.map(({ id }, index) => [id, index]));
    // Jira numbers its own priorities from the highest to the lowest.
    return ({ id }) => ranks.get(id) ?? Number(id);
  }, [priorities, error]);
}
