import { useEffectEvent, useLayoutEffect, useState } from "react";
import type { Issue } from "../backend";
import { ACTIONS, actionKey, useActions, type ActionId } from "../shared/actions";
import { Picker } from "../shared/Picker";
import type { useTicks } from "./useTicks";
import "./SelectionBar.css";

const LABELS: [ActionId, string][] = [
  ["status", "Status"],
  ["assignee", "Assign"],
  ["priority", "Priority"],
  ["labels", "Labels"],
  ["otherField", "Other field"],
  ["moveIssues", "Move to another release"],
];

/** In the half of the window that has the keys. */
export const findSelectionBar = () =>
  document.querySelector(".half[data-active] .selection") ?? undefined;

interface Props {
  ticks: ReturnType<typeof useTicks>;
  canMove: boolean;
  /** The list has just got smaller. */
  onShown: () => void;
  onClear: () => void;
}

/** Below a list with selected issues. It says how many a change is for and what can change. */
export function SelectionBar({ ticks, canMove, onShown, onClear }: Props) {
  const { active, away, hidden } = ticks;
  const actions = useActions();
  const [anchor, setAnchor] = useState<Element>();
  const handleShown = useEffectEvent(onShown);
  useLayoutEffect(() => {
    handleShown();
  }, []);
  return (
    <div className="selection" role="group" aria-label="Selected issues">
      <div className="changes">
        <strong role="status">{active.length} selected</strong>
        {active.length > 0 &&
          LABELS.filter(([id]) => id !== "moveIssues" || canMove).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-label={ACTIONS[id].name}
              onClick={(event) => actions.run(id, undefined, event.currentTarget)}
            >
              {label} <kbd>{actionKey(ACTIONS[id])}</kbd>
            </button>
          ))}
      </div>
      <div className="others">
        {away.length > 0 && (
          <button type="button" onClick={(event) => setAnchor(event.currentTarget)}>
            {away.length} no longer shown here
          </button>
        )}
        {hidden.length > 0 && (
          <span className="muted">
            {hidden.length} hidden, {hidden.length === 1 ? "stays" : "stay"} unchanged
          </span>
        )}
        <button type="button" onClick={onClear}>
          Clear <kbd>{actionKey(ACTIONS.close)}</kbd>
        </button>
      </div>
      {anchor && away.length > 0 && (
        <AwayPicker
          issues={away}
          anchor={anchor}
          onDeselect={ticks.toggle}
          onClose={() => setAnchor(undefined)}
        />
      )}
    </div>
  );
}

interface AwayPickerProps {
  issues: Issue[];
  anchor: Element;
  onDeselect: (issue: Issue) => void;
  onClose: () => void;
}

/** Nothing else in the window shows these issues. */
const AwayPicker = ({ issues, anchor, onDeselect, onClose }: AwayPickerProps) => (
  <Picker
    label="Deselect issues that are no longer shown here"
    placeholder="Deselect"
    anchor={anchor}
    width={400}
    choices={issues.map((issue) => ({
      id: issue.id,
      label: `${issue.key} ${issue.summary}`,
      isChosen: true,
      value: issue,
    }))}
    empty=""
    onChoose={onDeselect}
    onClose={onClose}
  />
);
