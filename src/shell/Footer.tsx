import { useSyncExternalStore } from "react";
import type { Changes, SyncStatus } from "../backend";
import { ACTIONS, actionKey, useActions, type ActionId } from "../shared/actions";
import { shortDate } from "../shared/dates";
import { LostUploads } from "./LostUploads";
import { RejectedChanges } from "./RejectedChanges";

/** These lead to everything else. */
const ALWAYS: ActionId[] = ["search", "shortcuts"];

interface Props {
  /** What has just happened. Covers the hints. */
  notice: string | undefined;
  /** The actions whose keys help most right now. */
  hints: ActionId[];
  sync: SyncStatus | undefined;
  changes: Changes | undefined;
  /** Set while the saved login does not work. */
  onLogin: (() => void) | undefined;
}

export function Footer({ notice, hints, sync, changes, onLogin }: Props) {
  const { subscribe, current } = useActions();
  const { several } = useSyncExternalStore(subscribe, current);
  const useful = hints.filter((id) => !several || ACTIONS[id].scope !== "one");
  const waiting = changes?.waiting;
  const state = [
    waiting && (waiting === 1 ? "1 change waiting." : `${waiting} changes waiting.`),
    sync?.error,
    sync?.lastSync && `Synced ${shortDate(sync.lastSync)}`,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="bottom">
      <RejectedChanges rejected={changes?.rejected ?? []} />
      <LostUploads />
      <footer className="footer">
        {notice === undefined ? (
          <div className="hints">
            {[...useful, ...ALWAYS].map((id) => (
              <span key={id}>
                <kbd>{actionKey(ACTIONS[id])}</kbd> {ACTIONS[id].name}
              </span>
            ))}
          </div>
        ) : (
          <span className="notice" role="status">
            {notice}
          </span>
        )}
        <span className="sync" role="status" title={state}>
          {state}
        </span>
        {onLogin && (
          <button type="button" onClick={onLogin}>
            Log in
          </button>
        )}
      </footer>
    </div>
  );
}
