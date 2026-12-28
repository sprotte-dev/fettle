import { discardChange, retryChange, type Changes, type SyncStatus } from "../backend";
import { ACTIONS, actionKey, type ActionId } from "../shared/actions";
import { shortDate } from "../shared/dates";
import { announce } from "../shared/saved";
import { RejectedChanges } from "./RejectedChanges";

interface Props {
  /** The actions whose keys help most right now. */
  hints: ActionId[];
  sync: SyncStatus | undefined;
  changes: Changes | undefined;
}

export function Footer({ hints, sync, changes }: Props) {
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
      <RejectedChanges
        rejected={changes?.rejected ?? []}
        onRetry={(id) => retryChange(id).then(() => announce("all"))}
        onDiscard={(id) => discardChange(id).then(() => announce("all"))}
      />
      <footer className="footer">
        {hints.map((id) => (
          <span key={id}>
            <kbd>{actionKey(ACTIONS[id])}</kbd> {ACTIONS[id].name}
          </span>
        ))}
        <span className="sync" role="status" title={state}>
          {state}
        </span>
      </footer>
    </div>
  );
}
