import { use, useEffect, useMemo, useState } from "react";
import type { Column, ListId } from "../backend";
import { listKey, MemoryContext } from "../shared/saved";

/**
 * The columns that the user has hidden on a board, also after a restart. Every filter saved for the
 * board shares them. Jira gives columns no ID, so Fettle keeps their names and statuses.
 */
export function useHiddenColumns(list: ListId, columns: Column[]) {
  const memory = use(MemoryContext);
  const key = `hiddenColumns:${listKey(list)}`;
  const [saved, setHidden] = useState<Column[]>(() => JSON.parse(memory.stored(key) ?? "[]"));
  // One that is missing can come back, because the statuses of a project load after its issues.
  const hidden = useMemo(
    () => saved.map((column) => findAgain(column, columns) ?? column),
    [saved, columns],
  );
  // A column that changes little by little is still known after the last step.
  if (hidden.some((column, index) => column !== saved[index])) setHidden(hidden);
  useEffect(() => memory.store(key, JSON.stringify(hidden)), [memory, key, hidden]);
  return [hidden, setHidden] as const;
}

/**
 * Finds a column after it has changed in Jira: under its old name with other statuses, or under a
 * new name with nothing but its old statuses. Two columns of a project can have the same name.
 */
function findAgain({ name, statusIds }: Column, columns: Column[]) {
  const isKnown = (id: string) => statusIds.includes(id);
  const named = columns.filter((column) => column.name === name);
  const related = columns.filter((column) => column.statusIds.some(isKnown));
  return (
    related.find((column) => named.includes(column)) ??
    related.find((column) => column.statusIds.every(isKnown)) ??
    (named.length === 1 ? named[0] : undefined)
  );
}
