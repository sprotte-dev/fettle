import { useEffect, useEffectEvent, useState } from "react";
import { loadIssue, readIssue } from "../backend";
import { announce, useSaved } from "./saved";

/** Moving quickly through a list must not ask Jira for every issue on the way. */
export const SETTLED = 250;

/** An issue with its details. Loads what is missing or outdated once it stays open. */
export function useIssue(id: string) {
  const { value: details, error } = useSaved({
    key: id,
    read: () => readIssue(id),
    isAffected: ({ issues }) => issues.includes(id) || issues.some((other) => isShown(other)),
  });
  /** Whether the page of the issue also shows this one. */
  function isShown(other: string): boolean {
    const { links = [], subtasks = [] } = details?.content ?? {};
    return links.some(({ issue }) => issue.id === other) || subtasks.some(({ id }) => id === other);
  }
  const isMissing =
    details &&
    (details.detailsFrom !== details.updated ||
      details.transitions === null ||
      details.content === null);
  /** Names what has to be loaded, so that a newer version is loaded again. */
  const missing = isMissing ? `${id} ${details.updated}` : undefined;
  const [tried, setTried] = useState<{ missing: string; error?: string }>();
  const hasFailed = missing !== undefined && tried?.missing === missing;

  const load = useEffectEvent(async (missing: string, isCurrent: () => boolean) => {
    let error: string | undefined;
    try {
      await loadIssue(id);
      await announce({ issues: [id], lists: [], projects: false });
    } catch (reason) {
      error = String(reason);
    }
    if (isCurrent()) setTried({ missing, error });
  });

  useEffect(() => {
    if (missing === undefined || hasFailed) return;
    let isCurrent = true;
    const timer = setTimeout(() => load(missing, () => isCurrent), SETTLED);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [missing, hasFailed]);

  return {
    /** `null` when the issue is no longer saved. */
    details,
    error,
    isLoading: missing !== undefined && !hasFailed,
    /** Why the details are still missing or outdated. */
    loadError: hasFailed ? (tried.error ?? "Jira has not sent them yet.") : undefined,
    retry: () => setTried(undefined),
  };
}
