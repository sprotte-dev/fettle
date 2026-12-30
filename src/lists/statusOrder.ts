import type { Column, KnownStatus, Status, StatusCategory } from "../backend";

/** Begun work comes first in a list. */
const IN_LISTS: StatusCategory[] = ["inProgress", "toDo", "done"];
/** Work moves to the right on a board. */
const ON_BOARDS: StatusCategory[] = ["toDo", "inProgress", "done"];

/** Statuses with the same name and category count as the same, whatever their IDs are. */
export const statusKey = ({ name, category }: Pick<Status, "name" | "category">) =>
  `${category} ${name}`;

export interface StatusOrder {
  /** Also those that Jira does not have at the moment. They keep their place. */
  all: KnownStatus[];
  /** What the user can put in order. */
  shown: KnownStatus[];
}

/**
 * Puts all known statuses in the order of the user, who may have chosen `own` before some of them
 * existed. A renamed status keeps its place, and a new one goes to where it would be by default,
 * next to others of its stage.
 */
export function orderStatuses(own: KnownStatus[], known: KnownStatus[]): StatusOrder {
  const byKey = new Map(known.map((status) => [statusKey(status), status]));
  const missing = new Map(byKey);
  for (const status of own) missing.delete(statusKey(status));

  const all = own.map((saved) => {
    const same = byKey.get(statusKey(saved));
    if (same) return same;
    const renamed = [...missing.values()].find(({ ids }) =>
      ids.some((id) => saved.ids.includes(id)),
    );
    if (renamed) missing.delete(statusKey(renamed));
    return renamed ?? saved;
  });

  /** Without any of its stage, the next one that has some starts there. */
  const startOf = (stage: StatusCategory) => {
    const stages = IN_LISTS.slice(IN_LISTS.indexOf(stage));
    const starts = stages.map((stage) => all.findIndex((other) => other.stage === stage));
    return starts.find((start) => start >= 0) ?? all.length;
  };
  for (const stage of IN_LISTS) {
    const path = known.filter((status) => status.stage === stage);
    path.forEach((status, index) => {
      if (!missing.has(statusKey(status))) return;
      const place = index > 0 ? all.indexOf(path[index - 1]) + 1 : startOf(stage);
      all.splice(place, 0, status);
    });
  }
  return { all, shown: all.filter((status) => byKey.has(statusKey(status))) };
}

/** Moves one of the statuses in `shown` to another index there. */
export function moveStatus({ all, shown }: StatusOrder, from: number, to: number) {
  const moved = shown[from];
  const others = shown.filter((status) => status !== moved);
  const rest = all.filter((status) => status !== moved);
  const place = to === 0 ? rest.indexOf(others[0]) : rest.indexOf(others[to - 1]) + 1;
  return [...rest.slice(0, place), moved, ...rest.slice(place)];
}

/** Places a status in lists, and the column of a status on the board of a project. */
export function rankStatuses({ shown }: StatusOrder) {
  const places = new Map(shown.map((status, index) => [statusKey(status), index]));
  const byId = new Map(shown.flatMap(({ ids }, index) => ids.map((id) => [id, index] as const)));
  return {
    status(status: Status) {
      // An issue can still have the old name.
      const place = places.get(statusKey(status)) ?? byId.get(status.id);
      if (place !== undefined) return place;
      const { category } = status;
      const last = shown.findLastIndex((other) => other.stage === category);
      return last >= 0 ? last + 0.5 : shown.length + IN_LISTS.indexOf(category);
    },
    column({ statusIds }: Column) {
      const place = byId.get(statusIds[0]);
      if (place === undefined) return Infinity;
      return ON_BOARDS.indexOf(shown[place].stage) * shown.length + place;
    },
  };
}
