import { ShownPicker } from "../shared/ShownPicker";
import type { IssueGroup } from "./IssueList";

interface Props {
  groups: IssueGroup[];
  collapsed: string[];
  onToggle: (key: string) => void;
  onExpandAll: () => void;
  onClose: () => void;
}

/** Collapses the groups of a list or the lanes of a board without the mouse. */
export function GroupsPicker({ groups, collapsed, onToggle, onExpandAll, onClose }: Props) {
  return (
    <ShownPicker
      label="Collapse or expand groups"
      allLabel="Expand all groups"
      parts={groups.map(({ key, title = "", issues }) => ({
        name: title,
        count: issues.length,
        isHidden: collapsed.includes(key),
      }))}
      onToggle={(index) => onToggle(groups[index].key)}
      onShowAll={onExpandAll}
      onClose={onClose}
    />
  );
}
