import { use, useEffect, useEffectEvent } from "react";
import { readList, showList, type ListId } from "../backend";
import { listKey, MemoryContext, useSaved } from "../shared/saved";

/** The issues of the list or board on the screen. A list seen before is there at once. */
export function useList(id: ListId) {
  const key = listKey(id);
  const { lists } = use(MemoryContext);
  const show = useEffectEvent(() => showList(id));
  useEffect(() => {
    show();
  }, [key]);

  return useSaved({
    key,
    read: () => readList(id),
    isAffected: (changed) => changed.lists.some((list) => listKey(list) === key),
    cache: lists,
  });
}
