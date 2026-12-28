import { useEffect, useRef, useState } from "react";
import type { Column, Issue, Transition } from "../backend";
import { allowedTransitions, applyTransition } from "../shared/pickers";
import { waysInto } from "./columns";

/** A card that is on its way to another column. The board already shows it there. */
export interface CardMove {
  issue: Issue;
  column: Column;
  /** What only the user can answer: one of several statuses, or the resolution. */
  question?: "status" | Transition;
}

/** Moves cards by changing the status of their issues. `onError` gets a message for the user. */
export function useMoves(onError: (message: string) => void) {
  const [moves, setMoves] = useState<CardMove[]>([]);
  /** By issue ID. A move that is no longer in here has been cancelled. */
  const wanted = useRef(new Map<string, symbol>());
  useEffect(() => {
    const { current } = wanted;
    return () => current.clear();
  }, []);

  function cancel(issueId: string) {
    wanted.current.delete(issueId);
    setMoves((moves) => moves.filter(({ issue }) => issue.id !== issueId));
  }

  async function start(issue: Issue, column: Column) {
    cancel(issue.id);
    if (column.statusIds.includes(issue.status.id)) return;

    const id = Symbol();
    wanted.current.set(issue.id, id);
    const isWanted = () => wanted.current.get(issue.id) === id;
    const show = (question?: CardMove["question"]) =>
      setMoves((moves) => [
        ...moves.filter((move) => move.issue.id !== issue.id),
        { issue, column, question },
      ]);

    show();
    let question: CardMove["question"];
    try {
      const ways = waysInto(column, issue, await allowedTransitions(issue.id));
      if (!isWanted()) return;
      if (ways.length === 0) throw `Jira does not allow ${issue.key} to move to "${column.name}".`;
      question = ways.length > 1 ? "status" : await applyTransition(issue, ways[0], isWanted);
    } catch (error) {
      if (isWanted()) onError(String(error));
    }
    if (!isWanted()) return;
    if (question) show(question);
    else cancel(issue.id);
  }

  return { moves, start, cancel };
}
