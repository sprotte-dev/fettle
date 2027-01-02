import { use } from "react";
import type { FilterView, ListId, SavedFilter, Source } from "../backend";
import { isSameArrangement, type Arrangement } from "../lists/arrange";
import { isBlankQuery } from "../lists/names";
import {
  FILTER_FIELDS,
  fieldNameKey,
  isFiltering,
  isSameFilter,
  nameKey,
  NO_FILTER,
  type Filter,
} from "./filter";
import { listKey, MemoryContext, useRemembered } from "./saved";

/** A list, or a saved filter on it. */
export const sourceOf = (list: ListId, filterId: number | undefined): Source =>
  filterId === undefined ? list : { kind: "saved", id: filterId };

/** Names what the window shows. A saved filter has its own selection and scroll position. */
export const pageKey = (list: ListId, filterId: number | undefined) =>
  listKey(sourceOf(list, filterId));

/** What the user filters a list or board by. It is missing while the filter bar is closed. */
export function useFilter(list: ListId, savedFilter: SavedFilter | undefined) {
  const { names } = use(MemoryContext);
  const savedView = savedFilter?.view;
  // A query can be saved without one.
  const saved = savedView && isFiltering(savedView.filter) ? savedView.filter : undefined;
  const [current, setFilter] = useRemembered<Filter | undefined>(
    `filter:${pageKey(list, savedFilter?.id)}`,
    saved,
  );
  const isChanged = saved ? !isSameFilter(current ?? NO_FILTER, saved) : current !== undefined;

  /** What saving would keep, unless exactly that is saved already. */
  function unsaved(arrangement?: Arrangement): FilterView | undefined {
    const filter = current ?? NO_FILTER;
    const isSaved =
      savedView &&
      // The user can have changed the query.
      listKey(list) === listKey(savedView.list) &&
      isSameFilter(filter, savedView.filter) &&
      isSameArrangement(arrangement, savedView.arrangement);
    const isWorthSaving = isFiltering(filter) || (list.kind === "query" && !isBlankQuery(list));
    if (isSaved || !isWorthSaving) return;
    const chosen = [
      ...FILTER_FIELDS.map((field) => [field, filter[field]] as const),
      ...Object.entries(filter.others),
    ];
    const keys = [
      ...chosen.flatMap(([field, values]) => values.map((value) => nameKey(field, value))),
      ...Object.keys(filter.others).map(fieldNameKey),
    ];
    const known = keys.flatMap((key) => (names.has(key) ? [[key, names.get(key)!]] : []));
    return { list, filter, arrangement, names: Object.fromEntries(known) };
  }

  return {
    filter: current,
    setFilter,
    /** Goes back to the saved filter, or closes the filter bar. */
    reset: () => setFilter(saved),
    /** Whether `reset` changes anything. */
    isChanged,
    unsaved,
  };
}
