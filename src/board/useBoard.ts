import { use, useEffect, useState } from "react";
import { readBoard, type Board } from "../backend";
import { MemoryContext, useSaved } from "../shared/saved";

/** The columns and sprints of a board. One seen before is there at once. */
export function useBoard(id: string) {
  const { places } = use(MemoryContext);
  const key = `board:${id}`;
  const { value, error } = useSaved({
    key,
    read: () => readBoard(id),
    isAffected: ({ lists, projects }) =>
      projects || lists.some((list) => list.kind === "board" && list.id === id),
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
