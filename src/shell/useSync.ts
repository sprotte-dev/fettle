import { useEffect, useState } from "react";
import { listChanges, onSync, syncStatus, type SyncStatus } from "../backend";
import { retryPictures } from "../shared/Avatar";
import { announce, useSaved } from "../shared/saved";

/** Tells everything on the screen when the database changes. */
export function useSync() {
  /** Missing until nothing can change unnoticed any more. */
  const [isListening, setListening] = useState(false);
  const [sync, setSync] = useState<SyncStatus>();
  const { value: changes } = useSaved({
    key: "changes",
    read: listChanges,
    // A sync can also send a change without changing an issue.
    isAffected: () => true,
  });

  useEffect(() => {
    const listening = onSync(async ({ status, changed }) => {
      await announce(changed);
      setSync(status);
      if (!status.error) retryPictures();
    });
    listening.then(async () => {
      // What was read before may have changed unnoticed.
      announce("all");
      setListening(true);
      const status = await syncStatus();
      setSync((current) => current ?? status);
    });
    // The CLI can change the issues as well, without an event.
    const onFocus = () => announce("all");
    window.addEventListener("focus", onFocus);
    return () => {
      listening.then((stop) => stop());
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  return { isListening, sync, changes };
}
