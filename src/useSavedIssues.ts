import { useCallback, useEffect, useRef, useState } from "react";
import {
  listChanges,
  listIssues,
  onSync,
  syncStatus,
  type Changes,
  type Issue,
  type SyncStatus,
} from "./backend";

/**
 * The saved issues, the changes Jira does not have yet and the state of the sync, all kept up
 * to date.
 */
export function useSavedIssues() {
  const [issues, setIssues] = useState<Issue[]>();
  const [changes, setChanges] = useState<Changes>();
  const [error, setError] = useState<string>();
  const [sync, setSync] = useState<SyncStatus>();
  const latestRequest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latestRequest.current;
    try {
      const [issues, changes] = await Promise.all([listIssues(), listChanges()]);
      // A slow older answer must not replace a newer one.
      if (request === latestRequest.current) {
        setIssues(issues);
        setChanges(changes);
        setError(undefined);
      }
      return issues;
    } catch (error) {
      if (request === latestRequest.current) setError(String(error));
      return [];
    }
  }, []);

  useEffect(() => {
    const listening = onSync(async ({ status, changed }) => {
      if (changed.issues.length + changed.lists.length > 0) await reload();
      setSync(status);
    });
    // Listening comes first, so that no sync can finish unnoticed in between.
    listening.then(async () => {
      const [status] = await Promise.all([syncStatus(), reload()]);
      setSync((current) => current ?? status);
    });
    // The CLI can change the issues as well, without an event.
    window.addEventListener("focus", reload);
    return () => {
      listening.then((stop) => stop());
      window.removeEventListener("focus", reload);
    };
  }, [reload]);

  return { issues, changes, error, sync, reload };
}
