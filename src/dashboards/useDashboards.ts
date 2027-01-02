import { readDashboards, type Dashboard } from "../backend";
import type { Shell } from "../shared/actions";
import { useAccount } from "../shared/saved";
import type { Saver } from "../shared/saver";
import { useSetting } from "../shared/useSetting";

export type ChangeDashboards = (change: (dashboards: Dashboard[]) => Dashboard[]) => void;
export type ChangeDashboard = (id: string, change: (dashboard: Dashboard) => Dashboard) => void;

/** All dashboards of the account. */
export function useDashboards(saver: Saver<Dashboard[]>, tell: Shell["tell"]) {
  const account = useAccount();
  const { value, error, change } = useSetting({
    key: "dashboards",
    read: async () => (await readDashboards(account)) ?? [],
    saver,
    tell,
  });

  const changeOne: ChangeDashboard = (id, changeIt) =>
    change((dashboards) =>
      dashboards.map((dashboard) => (dashboard.id === id ? changeIt(dashboard) : dashboard)),
    );

  return { dashboards: value, error, change, changeOne };
}
