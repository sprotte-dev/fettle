import { useMemo } from "react";
import type { ListId } from "../backend";
import { isTexts, parseSaved } from "../shared/parseSaved";
import { listKey, useStored } from "../shared/saved";
import type { Grouping, LaneGrouping } from "./arrange";

type Collapsed = Partial<Record<Grouping | LaneGrouping, string[]>>;

const NONE: string[] = [];
const isCollapsed = (saved: Collapsed) => Object.values(saved).every(isTexts);

/**
 * The keys of the groups or lanes that the user has collapsed in a list or board, also after a
 * restart. Every filter saved for the list shares them, and every way to group has its own.
 */
export function useCollapsed(list: ListId, group: Grouping | LaneGrouping) {
  const [stored, store] = useStored(`collapsed:${listKey(list)}`);
  const saved = useMemo(() => parseSaved(stored, isCollapsed) ?? {}, [stored]);
  const change = (collapsed: string[]) => store(JSON.stringify({ ...saved, [group]: collapsed }));
  return [saved[group] ?? NONE, change] as const;
}
