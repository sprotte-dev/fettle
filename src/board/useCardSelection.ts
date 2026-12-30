import { useState } from "react";
import type { Issue } from "../backend";
import { useRemembered } from "../shared/saved";
import { findCard, nextFilled, type FilledColumn, type Position } from "./columns";
import type { CardMove } from "./useMoves";

/**
 * The selected card of a board. It stays when others appear above it or when it moves to another
 * column. When it disappears or its column is hidden, the one that takes its place is next. An issue
 * that the user opens is selected as well. A card in `moves` can still come back from a hidden column
 * and is selected again then.
 */
export function useCardSelection(
  key: string,
  columns: FilledColumn[],
  openId: string | undefined,
  moves: CardMove[],
) {
  const [saved, setPlace] = useRemembered<{ id?: string; column?: number; index: number }>(
    `selection:${key}`,
    { index: 0 },
  );
  // A project that was a list until now only knows the issue.
  const place = { column: 0, ...saved };
  const [followedId, setFollowedId] = useState<string>();

  let position = findCard(columns, place.id);
  // Before the cards are loaded, there is nothing to select.
  if (openId !== followedId && columns.some(({ issues }) => issues.length > 0)) {
    setFollowedId(openId);
    position = findCard(columns, openId) ?? position;
  }
  position ??= closestCard(columns, place);
  const selected: Issue | undefined =
    position && columns[position.column].issues[position.index];
  if (
    position &&
    selected &&
    !moves.some(({ issue }) => issue.id === place.id) &&
    (selected.id !== place.id || position.column !== place.column || position.index !== place.index)
  ) {
    setPlace({ ...position, id: selected.id });
  }

  return {
    selected,
    position,
    select({ column, index }: Position): Issue {
      const { issues } = columns[column];
      const target = Math.min(Math.max(index, 0), issues.length - 1);
      setPlace({ column, index: target, id: issues[target].id });
      return issues[target];
    },
    /** Unless the selected card stays on the board, the first one of its column is next. */
    resetIndex: () => setPlace((place) => ({ ...place, index: 0 })),
  };
}

function closestCard(columns: FilledColumn[], { column, index }: Position): Position | undefined {
  const place = columns[column];
  const count = place && !place.isHidden ? place.issues.length : 0;
  if (count > 0) return { column, index: Math.min(index, count - 1) };
  const other =
    nextFilled(columns, column, "right") ??
    // The board can have lost columns.
    nextFilled(columns, Math.min(column, columns.length), "left");
  return other === undefined ? undefined : { column: other, index: 0 };
}
