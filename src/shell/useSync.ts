import { useEffect, useState } from "react";
import { listChanges, onSync, syncStatus, type SyncStatus } from "../backend";
import { retryPictures } from "../shared/Avatar";
import { announce, useAccount, useSaved } from "../shared/saved";

/**
 * Whether something is about another account than the one on the screen. Before that is known,
 * everything is about it.
 */
const isOther = (about: string | null, account: string) =>
  about !== null && account !== "" && about !== account;

/** Tells everything on the screen when the database changes. */
export function useSync() {
  const account = useAccount();
  /** Missing until nothing can change unnoticed any more. */
  const [isListening, setListening] = useState(false);
  const [listenError, setListenError] = useState<string>();
  const [sync, setSync] = useState<SyncStatus>();
  const { value: changes } = useSaved({
    key: "changes",
    read: () => listChanges(account),
    // A sync can also send a change without changing an issue.
    isAffected: () => true,
  });

  useEffect(() => {
    if (listenError !== undefined) return;
    let active = true;
    let latest = 0;
    const listening = onSync(async ({ account: about, status, changed }) => {
      if (!active || isOther(about, account)) return;
      if (isOther(status.account, account)) return void announce(changed ?? "all");
      const event = ++latest;
      await announce(changed ?? "all");
      if (!active || event !== latest) return;
      setSync(status);
      if (!status.error) retryPictures();
    });
    listening.then(
      () => {
        if (!active) return;
        // What was read before may have changed unnoticed.
        void announce("all");
        setListening(true);
        syncStatus().then(
          (status) => {
            if (!isOther(status.account, account)) setSync((current) => current ?? status);
          },
          (error) =>
            setSync(
              (current) => current ?? { account: null, lastSync: null, error: String(error) },
            ),
        );
      },
      (error) => {
        if (active) setListenError(String(error));
      },
    );
    // The CLI can change the issues as well, without an event.
    const onFocus = () => announce("all");
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      // Registration may have failed, or the window may already be gone.
      listening.then((stop) => stop()).catch(() => {});
      window.removeEventListener("focus", onFocus);
    };
  }, [listenError, account]);

  const retry = () => setListenError(undefined);

  return { isListening, listenError, retry, sync, changes };
}
