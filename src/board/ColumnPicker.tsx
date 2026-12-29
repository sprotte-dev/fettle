import { Picker, type Choice } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import type { FilledColumn } from "./columns";

interface Props {
  anchor?: Anchor;
  columns: FilledColumn[];
  onToggle: (index: number) => void;
  onShowAll: () => void;
  onClose: () => void;
}

/** Stays open, so that several columns can be hidden. */
export function ColumnPicker({ anchor, columns, onToggle, onShowAll, onClose }: Props) {
  const choices: Choice<number | undefined>[] = columns.map(
    ({ column, issues, isHidden }, index) => ({
      id: String(index),
      label: column.name,
      remark: String(issues.length),
      isChosen: !isHidden,
      value: index,
    }),
  );
  if (columns.some(({ isHidden }) => isHidden)) {
    choices.push({ id: "all", label: "Show all columns", value: undefined });
  }
  return (
    <Picker
      label="Show or hide columns"
      anchor={anchor}
      choices={choices}
      empty=""
      onChoose={(index) => (index === undefined ? onShowAll() : onToggle(index))}
      onClose={onClose}
    />
  );
}
