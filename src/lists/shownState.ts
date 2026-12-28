import type { ListId, ListState, SyncStatus } from "../backend";

/** A project that was just chosen has no state until the sync gets to it. */
export function shownState(
  list: ListId,
  state: ListState | undefined,
  sync: SyncStatus | undefined,
): ListState | undefined {
  if (list.kind !== "project" || state?.synced || state?.error) return state;
  const error = sync?.error ?? null;
  return { synced: null, isLoading: error === null, error, isShortened: false };
}
