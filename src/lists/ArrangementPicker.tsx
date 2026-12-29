import { useRef, useState } from "react";
import type { ListId } from "../backend";
import { ACTIONS, useActions } from "../shared/actions";
import { ArrangeIcon } from "../shared/icons";
import { Picker, type Choice } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import { ActionButton } from "../shared/Tooltip";
import type { Arrangement, Arranging, Grouping, Sort } from "./arrange";

const SORTS: [Sort, string][] = [
  ["opened", "Sort by last opened"],
  ["jira", "Sort like in Jira"],
  ["updated", "Sort by last update"],
  ["priority", "Sort by priority"],
  ["key", "Sort by key"],
  ["due", "Sort by due date"],
];
/** Some lists have an order of their own. */
const ONLY_IN: Partial<Record<Sort, ListId["kind"]>> = { opened: "recent", jira: "filter" };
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

/** The button for the title bar and what it opens. Both are missing when there is nothing to arrange. */
export function useArrangementPicker(list: ListId, arranging: Arranging | undefined) {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  if (!arranging) return {};
  return {
    open: () => setOpen(true),
    button: (
      <span ref={button}>
        <ActionButton action="arrange">
          <ArrangeIcon />
        </ActionButton>
      </span>
    ),
    picker: isOpen && (
      <ArrangementPicker
        list={list}
        anchor={button.current ?? undefined}
        arrangement={arranging.arrangement}
        onChange={arranging.onArrange}
        onClose={() => setOpen(false)}
      />
    ),
  };
}

/** Stays open, so that the order and the groups can be chosen together. */
function ArrangementPicker({ list, anchor, arrangement, onChange, onClose }: Props) {
  const { shell } = useActions();
  const isByStatus = arrangement.isBoard || arrangement.group === "status";
  const choices: Choice<Partial<Arrangement> | "statuses">[] = [
    ...SORTS.filter(([sort]) => !(sort in ONLY_IN) || ONLY_IN[sort] === list.kind).map(
      ([sort, label]) => ({
        id: `sort-${sort}`,
        label,
        isChosen: sort === arrangement.sort,
        value: { sort },
      }),
    ),
    ...(arrangement.isBoard ? [] : GROUPINGS).map(([group, label]) => ({
      id: `group-${group}`,
      label,
      isChosen: group === arrangement.group,
      value: { group },
    })),
    ...(isByStatus
      ? [{ id: "statuses", label: ACTIONS.arrangeStatuses.name, value: "statuses" as const }]
      : []),
  ];
  return (
    <Picker
      label={arrangement.isBoard ? "Sort" : "Sort and group"}
      anchor={anchor}
      choices={choices}
      empty=""
      onChoose={(change) => {
        if (change === "statuses") {
          onClose();
          return shell.arrangeStatuses(anchor);
        }
        const next = { ...arrangement, ...change };
        // A new order starts with its first issue, and this one is not new.
        if (next.sort !== arrangement.sort || next.group !== arrangement.group) onChange(next);
      }}
      onClose={onClose}
    />
  );
}
