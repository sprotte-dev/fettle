import { use, useEffect, useState } from "react";
import { readBoard, type Board, type ListId } from "../backend";
import { listKey, MemoryContext, useSaved } from "../shared/saved";

/** The columns and sprints of a board. One seen before is there at once. */
export function useBoard(list: ListId) {
  const { places } = use(MemoryContext);
  const id = listKey(list);
  const key = `columns:${id}`;
  const { value, error } = useSaved({
    key,
    read: () => readBoard(list),
    isAffected: ({ lists, projects }) =>
      projects || lists.some((list) => listKey(list) === id),
  });
  useEffect(() => {
    if (value !== undefined) places.set(key, value);
  }, [places, key, value]);
  return { board: value === undefined ? (places.get(key) as Board | null | undefined) : value, error };
}

/** The chosen sprint of a Scrum board, also after a restart. */
export function useSprint(board: Board | null | undefined) {
  const memory = use(MemoryContext);
  const [chosenId, setChosenId] = useState<string>();
  if (!board) return { sprint: undefined, choose: setChosenId };
  const key = `sprint:${board.id}`;
  const id = chosenId ?? memory.stored(key);
  return {
    sprint: board.sprints.find((sprint) => sprint.id === id) ?? board.sprints[0],
    choose(id: string) {
      memory.store(key, id);
      setChosenId(id);
    },
  };
}
