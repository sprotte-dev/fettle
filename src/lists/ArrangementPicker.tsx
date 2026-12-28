import type { ListId } from "../backend";
import { Picker, type Choice } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import type { Arrangement, Grouping, Sort } from "./arrange";

const SORTS: [Sort, string][] = [
  ["opened", "Sort by last opened"],
  ["updated", "Sort by last update"],
  ["priority", "Sort by priority"],
  ["key", "Sort by key"],
  ["due", "Sort by due date"],
];
const GROUPINGS: [Grouping, string][] = [
  ["status", "Group by status"],
  ["assignee", "Group by assignee"],
  ["priority", "Group by priority"],
  ["none", "No groups"],
];

interface Props {
  list: ListId;
  anchor?: Anchor;
  arrangement: Arrangement;
  onChange: (arrangement: Arrangement) => void;
  onClose: () => void;
}

/** Stays open, so that the order and the groups can be chosen together. */
export function ArrangementPicker({ list, anchor, arrangement, onChange, onClose }: Props) {
  const choices: Choice<Partial<Arrangement>>[] = [
    ...SORTS.filter(([sort]) => sort !== "opened" || list.kind === "recent").map(
      ([sort, label]) => ({
        id: `sort-${sort}`,
        label,
        isChosen: sort === arrangement.sort,
        value: { sort },
      }),
    ),
    ...GROUPINGS.map(([group, label]) => ({
      id: `group-${group}`,
      label,
      isChosen: group === arrangement.group,
      value: { group },
    })),
  ];
  return (
    <Picker
      label="Sort and group"
      anchor={anchor}
      choices={choices}
      empty=""
      onChoose={(change) => {
        const next = { ...arrangement, ...change };
        // A new order starts with its first issue, and this one is not new.
        if (next.sort !== arrangement.sort || next.group !== arrangement.group) onChange(next);
      }}
      onClose={onClose}
    />
  );
}
