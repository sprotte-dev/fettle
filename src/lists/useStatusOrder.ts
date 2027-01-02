import { useMemo } from "react";
import { listStatuses, readStatusOrder, type KnownStatus } from "../backend";
import type { Shell } from "../shared/actions";
import { useAccount, useSaved, useUnchanged } from "../shared/saved";
import type { Saver } from "../shared/saver";
import { useSetting } from "../shared/useSetting";
import { orderStatuses } from "./statusOrder";

/** The order of all statuses, which every list of the account shares. */
export function useStatusOrder(saver: Saver<KnownStatus[]>, tell: Shell["tell"]) {
  const account = useAccount();
  const known = useSaved({
    key: "statuses",
    read: () => listStatuses(account),
    isAffected: ({ lists, projects }) => projects || lists.length > 0,
  });
  const setting = useSetting({
    key: "statusOrder",
    read: async () => (await readStatusOrder(account)) ?? [],
    saver,
    tell,
  });
  const isRead = known.value !== undefined && setting.value !== undefined;
  // What was read before is still there when reading it again fails.
  const error = isRead ? undefined : (known.error ?? setting.error);
  const own = useUnchanged(setting.value);
  const statuses = useUnchanged(known.value);
  const order = useMemo(() => orderStatuses(own ?? [], statuses ?? []), [own, statuses]);
  return {
    /** Missing while it is read. A list without it would move right after. */
    order: isRead || error !== undefined ? order : undefined,
    /** What the user has chosen. Only another choice makes it another object. */
    own: own?.length ? own : undefined,
    error,
    change: (next: KnownStatus[]) => setting.change(() => next),
  };
}
