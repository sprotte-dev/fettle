import { useRef, useState } from "react";
import type { ListId } from "../backend";
import { ACTIONS, useActions } from "../shared/actions";
import { ArrangeIcon } from "../shared/icons";
import { Picker, type Choice } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import { ActionButton } from "../shared/Tooltip";
import { byField, type Arrangement, type Arranging, type Grouping, type Sort } from "./arrange";
import { isGroupable, useListFields } from "../shared/listFields";

const SORTS: [Sort, string][] = [
  ["opened", "Last opened"],
  ["jira", "Order in Jira"],
  ["updated", "Last update"],
  ["priority", "Priority"],
  ["key", "Key"],
  ["due", "Due date"],
];
/** Some lists have an order of their own. */
const ONLY_IN: Partial<Record<Sort, ListId["kind"]>> = { opened: "recent", jira: "filter" };
const GROUPINGS: [Grouping, string][] = [
  ["status", "Status"],
  ["assignee", "Assignee"],
  ["priority", "Priority"],
];
/** Above what does not only change this list. */
const FOR_ALL = "All lists and boards";
/** Enough to see all parts at once, unless there are many fields. */
const HEIGHT = 600;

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
  const fields = useListFields();
  const sorts: [Sort, string][] = [
    ...SORTS.filter(([sort]) => !(sort in ONLY_IN) || ONLY_IN[sort] === list.kind),
    // Every list can be sorted by due date anyway.
    ...fields
      .filter(({ id }) => id !== "duedate")
      .map((field): [Sort, string] => [byField(field), field.name]),
  ];
  const groupings: [Grouping, string][] = [
    ...GROUPINGS,
    ...fields
      .filter(isGroupable)
      .map((field): [Grouping, string] => [byField(field), field.name]),
    ["none", "None"],
  ];
  const choices: Choice<Partial<Arrangement> | "statuses" | "fields">[] = [
    ...sorts.map(([sort, label]) => ({
      id: `sort-${sort}`,
      section: "Sort by",
      label,
      isChosen: sort === arrangement.sort,
      value: { sort },
    })),
    ...(arrangement.isBoard ? [] : groupings).map(([group, label]) => ({
      id: `group-${group}`,
      section: "Group by",
      label,
      isChosen: group === arrangement.group,
      value: { group },
    })),
    ...(isByStatus
      ? [
          {
            id: "statuses",
            section: FOR_ALL,
            label: ACTIONS.arrangeStatuses.name,
            value: "statuses" as const,
          },
        ]
      : []),
    { id: "fields", section: FOR_ALL, label: "Choose fields", value: "fields" },
  ];
  return (
    <Picker
      label={arrangement.isBoard ? "Sort" : "Sort and group"}
      anchor={anchor}
      height={HEIGHT}
      choices={choices}
      empty=""
      onChoose={(change) => {
        if (change === "statuses") {
          onClose();
          return shell.arrangeStatuses(anchor);
        }
        if (change === "fields") {
          onClose();
          return shell.chooseFields(anchor);
        }
        const next = { ...arrangement, ...change };
        // A new order starts with its first issue, and this one is not new.
        if (next.sort !== arrangement.sort || next.group !== arrangement.group) onChange(next);
      }}
      onClose={onClose}
    />
  );
}
