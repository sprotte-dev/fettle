import type { ListId, ListState, SyncStatus } from "../backend";
import { isBlankQuery } from "./names";

/** Without a state until the sync gets to them. */
const NEW_AT_FIRST: ListId["kind"][] = ["project", "filter", "query", "releases", "release"];

/** Shows a list as loading that was just chosen or opened. */
export function shownState(
  list: ListId,
  state: ListState | undefined,
  sync: SyncStatus | undefined,
): ListState | undefined {
  const isNew = NEW_AT_FIRST.includes(list.kind) && !isBlankQuery(list);
  if (!isNew || state?.synced || state?.error) return state;
  const error = sync?.error ?? null;
  return { synced: null, isLoading: error === null, error, isShortened: false };
}
