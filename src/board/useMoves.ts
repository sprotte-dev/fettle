import { use, useEffect, useRef, useState } from "react";
import { readIssue, readSession, type Column, type Issue, type Transition } from "../backend";
import { useActions } from "../shared/actions";
import { DraftsContext } from "../shared/drafts";
import {
  allowedTransitions,
  applyTransition,
  completeTransition,
  needsAnswers,
} from "../shared/statusPickers";
import { useAccount } from "../shared/saved";
import { waysInto } from "./columns";

/** A card that is on its way to another column. The board already shows it there. */
export interface CardMove {
  issue: Issue;
  column: Column;
  /** What only the user can answer: one of several statuses, or what the new one requires. */
  question?: "status" | Transition;
  /** It is too late to cancel. */
  isSaving?: boolean;
}

/** Whether the move waits for Jira, so that the user can still cancel it. */
export const isWaiting = ({ question, isSaving }: CardMove) => !question && !isSaving;

/**
 * Moves cards by changing the status of their issues. `issues` are the saved ones, and `onError`
 * gets a message for the user. A move that waits for Jira also arrives when the user leaves the
 * board.
 */
export function useMoves(issues: Issue[], onError: (message: string) => void) {
  const [moves, setMoves] = useState<CardMove[]>([]);
  /** By issue ID. A move that is no longer in here has been cancelled. */
  const wanted = useRef(new Map<string, symbol>());
  /** By issue ID. Each settles when the change is saved and on the screen. */
  const saves = useRef(new Map<string, Promise<unknown>>());
  const account = useAccount();
  const actions = useActions();
  const drafts = use(DraftsContext);
  const hasLeft = useRef(false);
  useEffect(() => {
    hasLeft.current = false;
    return () => {
      hasLeft.current = true;
    };
  }, []);

  function cancel(issueId: string) {
    wanted.current.delete(issueId);
    setMoves((moves) => moves.filter(({ issue }) => issue.id !== issueId));
  }

  // The user or Jira can choose another status in the meantime, and that one is newer.
  useEffect(() => {
    for (const move of moves) {
      const saved = issues.find(({ id }) => id === move.issue.id);
      if (isWaiting(move) && saved?.status.id !== move.issue.status.id) cancel(move.issue.id);
    }
  }, [issues, moves]);

  async function start(issue: Issue, column: Column) {
    cancel(issue.id);
    const earlier = saves.current.get(issue.id);
    const isHome = () => column.statusIds.includes(issue.status.id);
    if (!earlier && isHome()) return;

    const id = Symbol();
    wanted.current.set(issue.id, id);
    const isWanted = () => wanted.current.get(issue.id) === id;
    const show = (state?: Pick<CardMove, "question" | "isSaving">) =>
      setMoves((moves) => [
        ...moves.filter((move) => move.issue.id !== issue.id),
        { issue, column, ...state },
      ]);
    const ask = (question: CardMove["question"]) => {
      if (hasLeft.current) {
        throw `${issue.key} did not move to "${column.name}", because it needs another choice from you.`;
      }
      show({ question });
    };
    /** Without the board, nothing else notices that something newer has happened. */
    const isOutdated = async () => {
      if (!hasLeft.current) return false;
      const [session, saved] = await Promise.all([readSession(), readIssue(issue.id)]);
      // The user can have switched to another account, whose issues can have the same IDs.
      return (session.account ?? "") !== account || saved?.status.id !== issue.status.id;
    };

    try {
      if (earlier) {
        show({ isSaving: true });
        await earlier;
        issue = (await readIssue(issue.id)) ?? issue;
        if (!isWanted()) return;
        if (isHome()) return cancel(issue.id);
      }
      show();
      const ways = waysInto(column, issue, await allowedTransitions(issue.id));
      if (!isWanted()) return;
      if (ways.length === 0) throw `Jira does not allow ${issue.key} to move to "${column.name}".`;
      if (ways.length > 1) return ask("status");
      const transition = await completeTransition(issue.id, ways[0]);
      const mustAsk = await needsAnswers(drafts, issue.id, transition);
      if (!isWanted()) return;
      if (mustAsk) return ask(transition);
      if (await isOutdated()) return;

      show({ isSaving: true });
      const save = applyTransition(account, issue, transition);
      saves.current.set(
        issue.id,
        save.catch(() => {}),
      );
      await save.finally(() => saves.current.delete(issue.id));
    } catch (error) {
      if (!isWanted()) return;
      if (hasLeft.current) actions.shell.tell(Promise.reject(error));
      else onError(String(error));
    }
    if (isWanted()) cancel(issue.id);
  }

  return { moves, start, cancel };
}
