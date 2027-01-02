import { useRef, useState } from "react";
import type { ListId } from "../backend";
import { ACTIONS, useActions } from "../shared/actions";
import { ArrangeIcon } from "../shared/icons";
import { Picker, type Choice } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import { ActionButton } from "../shared/Tooltip";
import {
  byField,
  type Arrangement,
  type Arranging,
  type ByField,
  type Grouping,
  type LaneGrouping,
  type Laning,
  type Sort,
} from "./arrange";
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
const ONLY_IN: Partial<Record<Sort, ListId["kind"][]>> = {
  opened: ["recent"],
  jira: ["filter", "query"],
};
/** For lists and for the lanes of a board. */
const GROUPINGS: ["assignee" | "priority", string][] = [
  ["assignee", "Assignee"],
  ["priority", "Priority"],
];
/** Above what does not only change this list. */
const FOR_ALL = "All lists and boards";
/** Enough to see all parts at once, unless there are many fields. */
const HEIGHT = 600;

type Change = Partial<Arrangement> | { lanes: LaneGrouping } | "statuses" | "fields";

interface Props {
  list: ListId;
  anchor?: Anchor;
  /** Missing for a board of Jira, which has an order of its own. */
  arrangement?: Arrangement;
  /** Only for a board. */
  laning?: Laning;
  onChange?: (arrangement: Arrangement) => void;
  onClose: () => void;
}

/** The button for the title bar and what it opens. Both are missing when there is nothing to arrange. */
export function useArrangementPicker(
  list: ListId,
  arranging: Arranging | undefined,
  laning?: Laning,
) {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  if (!arranging && !laning) return {};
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
        arrangement={arranging?.arrangement}
        laning={laning}
        onChange={arranging?.onArrange}
        onClose={() => setOpen(false)}
      />
    ),
  };
}

/** Stays open, so that the order and the groups can be chosen together. */
function ArrangementPicker({ list, anchor, arrangement, laning, onChange, onClose }: Props) {
  const { shell } = useActions();
  const isByStatus = arrangement?.isBoard || arrangement?.group === "status";
  const fields = useListFields();
  const sorts: [Sort, string][] = [
    ...SORTS.filter(([sort]) => ONLY_IN[sort]?.includes(list.kind) ?? true),
    // Every list can be sorted by due date anyway.
    ...fields
      .filter(({ id }) => id !== "duedate")
      .map((field): [Sort, string] => [byField(field), field.name]),
  ];
  const byFields = fields
    .filter(isGroupable)
    .map((field): [ByField, string] => [byField(field), field.name]);
  const groupings: [Grouping, string][] = [
    ["status", "Status"],
    ...GROUPINGS,
    ...byFields,
    ["none", "None"],
  ];
  const fromJira: [LaneGrouping, string][] = laning?.hasSwimlanes
    ? [["jira", "Swimlanes from Jira"]]
    : [];
  const laneGroupings: [LaneGrouping, string][] = [
    ...fromJira,
    ...GROUPINGS,
    ["epic", "Epic"],
    ...byFields,
    ["none", "None"],
  ];
  const choices: Choice<Change>[] = [
    ...(arrangement ? sorts : []).map(([sort, label]) => ({
      id: `sort-${sort}`,
      section: "Sort by",
      label,
      isChosen: sort === arrangement?.sort,
      value: { sort },
    })),
    ...(laning ? [] : groupings).map(([group, label]) => ({
      id: `group-${group}`,
      section: "Group by",
      label,
      isChosen: group === arrangement?.group,
      value: { group },
    })),
    ...(laning ? laneGroupings : []).map(([lanes, label]) => ({
      id: `group-${lanes}`,
      section: "Group by",
      label,
      isChosen: lanes === laning?.by,
      value: { lanes },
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
      label={arrangement ? "Sort and group" : "Group"}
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
        if ("lanes" in change) {
          if (change.lanes !== laning?.by) laning?.onChange(change.lanes);
          return;
        }
        if (!arrangement) return;
        const next = { ...arrangement, ...change };
        // A new order starts with its first issue, and this one is not new.
        if (next.sort !== arrangement.sort || next.group !== arrangement.group) onChange?.(next);
      }}
      onClose={onClose}
    />
  );
}
