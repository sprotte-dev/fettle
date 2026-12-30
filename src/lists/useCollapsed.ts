import { useMemo } from "react";
import type { ListId } from "../backend";
import { listKey, useStored } from "../shared/saved";
import type { Grouping } from "./arrange";

const NONE: string[] = [];

/**
 * The keys of the groups that the user has collapsed in a list, also after a restart. Every filter
 * saved for the list shares them, and every way to group has its own.
 */
export function useCollapsed(list: ListId, group: Grouping) {
  const [stored, store] = useStored(`collapsed:${listKey(list)}`);
  const saved = useMemo<Partial<Record<Grouping, string[]>>>(
    () => JSON.parse(stored ?? "{}"),
    [stored],
  );
  const change = (collapsed: string[]) => store(JSON.stringify({ ...saved, [group]: collapsed }));
  return [saved[group] ?? NONE, change] as const;
}
