import { Picker, type Choice } from "./Picker";
import type { Anchor } from "./Popover";

interface Props {
  label: string;
  /** Names the choice that brings everything back. */
  allLabel: string;
  anchor?: Anchor;
  /** Columns or groups. */
  parts: { name: string; count: number; isHidden: boolean }[];
  onToggle: (index: number) => void;
  onShowAll: () => void;
  onClose: () => void;
}

/** Asks which parts of a page to show. Stays open, so that several can be hidden. */
export function ShownPicker({
  label,
  allLabel,
  anchor,
  parts,
  onToggle,
  onShowAll,
  onClose,
}: Props) {
  const choices: Choice<number | undefined>[] = parts.map(({ name, count, isHidden }, index) => ({
    id: String(index),
    label: name,
    remark: String(count),
    isChosen: !isHidden,
    value: index,
  }));
  if (parts.some(({ isHidden }) => isHidden)) {
    choices.push({ id: "all", label: allLabel, value: undefined });
  }
  return (
    <Picker
      label={label}
      anchor={anchor}
      choices={choices}
      empty=""
      onChoose={(index) => (index === undefined ? onShowAll() : onToggle(index))}
      onClose={onClose}
    />
  );
}
