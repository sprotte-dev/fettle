import { useEffect, useEffectEvent, useState } from "react";
import { issueHistory, type HistoryEntry, type IssueDetails } from "../backend";
import { useAccount, useRemembered } from "../shared/saved";
import { SETTLED } from "../shared/useIssue";

interface Loaded {
  /** The `updated` time of the issue that it belongs to. */
  updated: string;
  entries: HistoryEntry[];
}

/**
 * What was changed in the issue, oldest first. Loads it when the user wants to see it, and again
 * when something has changed. Until then, it shows what it has loaded before.
 */
export function useHistory(
  { id, updated }: IssueDetails,
  isWanted: boolean,
  /** Runs just before something new appears. */
  onLoaded: () => void,
) {
  const account = useAccount();
  const [loaded, setLoaded] = useRemembered<Loaded | undefined>(`history:${id}`, undefined);
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);
  const [opened] = useState(() => performance.now());

  const load = useEffectEvent(async (isCurrent: () => boolean) => {
    try {
      const entries = await issueHistory(account, id);
      if (!isCurrent()) return;
      onLoaded();
      setLoaded({ updated, entries });
      setError(undefined);
    } catch (error) {
      if (isCurrent()) setError(String(error));
    }
  });
  const isMissing = isWanted && loaded?.updated !== updated;
  useEffect(() => {
    if (!isMissing) return;
    let isCurrent = true;
    // Only moving through a list has to wait, not switching to the history later.
    const wait = Math.max(opened + SETTLED - performance.now(), 0);
    const timer = setTimeout(() => load(() => isCurrent), wait);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [isMissing, updated, tries, opened]);

  function retry() {
    setError(undefined);
    setTries((tries) => tries + 1);
  }
  return { entries: loaded?.entries, error, retry };
}
