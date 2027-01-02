import { use, useMemo, useState } from "react";
import { listPriorities, type ListId, type SavedFilter } from "../backend";
import { parseSaved } from "../shared/parseSaved";
import {
  listKey,
  MemoryContext,
  useAccount,
  useSaved,
  useUnchanged,
  type Memory,
} from "../shared/saved";
import { pageKey } from "../shared/useFilter";
import { defaultArrangement, isArrangement, type Arrangement, type Rank } from "./arrange";
import { rankStatuses, type StatusOrder } from "./statusOrder";

/** A saved filter has its own, which only changes when the user saves it again. */
export function savedArrangement(
  memory: Memory,
  list: ListId,
  savedFilter: SavedFilter | undefined,
): Arrangement {
  const own = savedFilter?.view.arrangement;
  if (own && isArrangement(own)) return own;
  const saved = memory.stored(`arrangement:${listKey(list)}`);
  return parseSaved(saved, isArrangement) ?? defaultArrangement(list);
}

/**
 * How the user has sorted and grouped the list, also after a restart. For a saved filter, a change
 * only lasts until the user opens it from the sidebar again.
 */
export function useArrangement(list: ListId, savedFilter: SavedFilter | undefined) {
  const memory = use(MemoryContext);
  const key = `arrangement:${pageKey(list, savedFilter?.id)}`;
  const [arrangement, setArrangement] = useState(
    () =>
      (memory.places.get(key) as Arrangement | undefined) ??
      savedArrangement(memory, list, savedFilter),
  );

  function change(next: Arrangement) {
    if (savedFilter) memory.places.set(key, next);
    else memory.store(key, JSON.stringify(next));
    setArrangement(next);
  }
  return [arrangement, change] as const;
}

/** Missing while anything is read. A list sorted without it would move right after. */
export function useRank(statusOrder: StatusOrder | undefined): Rank | undefined {
  const account = useAccount();
  const { value: priorities, error } = useSaved({
    key: "priorities",
    read: () => listPriorities(account),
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
