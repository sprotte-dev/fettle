import { useRef, useState } from "react";
import { readDashboards, saveDashboards, type Dashboard } from "../backend";
import type { Shell } from "../shared/actions";
import { useSaved } from "../shared/saved";

export type ChangeDashboards = (change: (dashboards: Dashboard[]) => Dashboard[]) => void;
export type ChangeDashboard = (id: string, change: (dashboard: Dashboard) => Dashboard) => void;

/**
 * All dashboards of the account. Only this window changes them, so what it shows is always the
 * latest, and it saves them one after another.
 */
export function useDashboards(account: string, tell: Shell["tell"]) {
  const { value: saved, error } = useSaved({
    key: "dashboards",
    read: async () => (await readDashboards()) ?? [],
    isAffected: () => false,
  });
  const [changed, setChanged] = useState<Dashboard[]>();
  const latest = useRef<Dashboard[]>(undefined);
  const saving = useRef<Promise<unknown>>(Promise.resolve());

  const change: ChangeDashboards = (change) => {
    const before = latest.current ?? saved;
    // Saving now would lose those that are not read yet.
    if (!before) return;
    const next = change(before);
    latest.current = next;
    setChanged(next);
    const save = () => saveDashboards(account, next);
    // One that has failed must not keep the next one from being saved.
    saving.current = saving.current.then(save, save);
    tell(saving.current);
  };

  const changeOne: ChangeDashboard = (id, changeIt) =>
    change((dashboards) =>
      dashboards.map((dashboard) => (dashboard.id === id ? changeIt(dashboard) : dashboard)),
    );

  return { dashboards: changed ?? saved, error, change, changeOne };
}
