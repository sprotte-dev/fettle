import { useEffect, useEffectEvent, useMemo } from "react";
import type { Column, ListId } from "../backend";
import { isText, isTexts, parseSaved } from "../shared/parseSaved";
import { listKey, useStored } from "../shared/saved";

const areColumns = (saved: Column[]) =>
  saved.every(({ name, statusIds }) => isText(name) && isTexts(statusIds));

/**
 * The columns that the user has hidden on a board, also after a restart. Every filter saved for the
 * board shares them. Jira gives columns no ID, so Fettle keeps their names and statuses.
 */
export function useHiddenColumns(list: ListId, columns: Column[]) {
  const [stored, store] = useStored(`hiddenColumns:${listKey(list)}`);
  // One that is missing can come back, because the statuses of a project load after its issues.
  const hidden = useMemo(
    () =>
      (parseSaved(stored, areColumns) ?? []).map((column) => findAgain(column, columns) ?? column),
    [stored, columns],
  );
  const setHidden = (hidden: Column[]) => store(JSON.stringify(hidden));
  // A column that changes little by little is still known after the last step.
  const keep = useEffectEvent(() => setHidden(hidden));
  useEffect(() => keep(), [columns]);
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
