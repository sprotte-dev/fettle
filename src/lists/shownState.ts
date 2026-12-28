import type { ListId, ListState, SyncStatus } from "../backend";

/** A project or filter that was just chosen has no state until the sync gets to it. */
export function shownState(
  list: ListId,
  state: ListState | undefined,
  sync: SyncStatus | undefined,
): ListState | undefined {
  const isChosen = list.kind === "project" || list.kind === "filter";
  if (!isChosen || state?.synced || state?.error) return state;
  const error = sync?.error ?? null;
  return { synced: null, isLoading: error === null, error, isShortened: false };
}
