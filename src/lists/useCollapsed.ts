import { use, useState } from "react";
import type { ListId } from "../backend";
import { listKey, MemoryContext } from "../shared/saved";
import type { Grouping } from "./arrange";

const NONE: string[] = [];

/**
 * The keys of the groups that the user has collapsed in a list, also after a restart. Every filter
 * saved for the list shares them, and every way to group has its own.
 */
export function useCollapsed(list: ListId, group: Grouping) {
  const memory = use(MemoryContext);
  const key = `collapsed:${listKey(list)}`;
  const [saved, setSaved] = useState<Partial<Record<Grouping, string[]>>>(() =>
    JSON.parse(memory.stored(key) ?? "{}"),
  );

  function change(collapsed: string[]) {
    const next = { ...saved, [group]: collapsed };
    memory.store(key, JSON.stringify(next));
    setSaved(next);
  }
  return [saved[group] ?? NONE, change] as const;
}
