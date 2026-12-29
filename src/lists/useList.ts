import { use } from "react";
import { readList, type ListId } from "../backend";
import { listKey, MemoryContext, useSaved } from "../shared/saved";

/** The issues of a list or board. One seen before is there at once. */
export function useList(id: ListId) {
  const key = listKey(id);
  const { lists } = use(MemoryContext);
  return useSaved({
    key,
    read: () => readList(id),
    isAffected: (changed) => changed.lists.some((list) => listKey(list) === key),
    cache: lists,
  });
}
