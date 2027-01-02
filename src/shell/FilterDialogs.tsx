import { deleteFilter, saveFilter, type FilterView, type SavedFilter } from "../backend";
import { Confirm } from "../shared/Confirm";
import { isSameName, NameDialog } from "../shared/NameDialog";
import { announceLocal, useAccount } from "../shared/saved";

export type FilterTask =
  | { kind: "save"; view: FilterView; current?: SavedFilter }
  | { kind: "rename"; filter: SavedFilter }
  | { kind: "delete"; filter: SavedFilter };

interface Props {
  task: FilterTask;
  /** Those in the sidebar. A name that the user cannot see is free. */
  filters: SavedFilter[];
  onSaved: (filter: SavedFilter) => void;
  onDeleted: (filter: SavedFilter) => void;
  onClose: () => void;
}

export function FilterDialog({ task, filters, onSaved, onDeleted, onClose }: Props) {
  const account = useAccount();
  if (task.kind === "delete") {
    const { filter } = task;
    return (
      <Confirm
        title={`Delete "${filter.name}"?`}
        text="Only the filter is deleted. Its issues stay."
        action="Delete"
        onConfirm={async () => {
          await deleteFilter(account, filter.id);
          onDeleted(filter);
          await announceLocal(account, "savedFilters");
        }}
        onClose={onClose}
      />
    );
  }

  const isRenaming = task.kind === "rename";
  const known = isRenaming ? task.filter : task.current;
  const view = isRenaming ? task.filter.view : task.view;
  const isKnownName = (typed: string) => known !== undefined && isSameName(typed, known.name);

  function check(typed: string) {
    const taken = filters.find((filter) => isSameName(filter.name, typed));
    if (taken && taken.id !== known?.id) return "Another filter has this name already.";
  }

  function noteFor(typed: string) {
    if (isRenaming || !known) return;
    return isKnownName(typed) ? "This replaces the saved filter." : "This saves another filter.";
  }

  return (
    <NameDialog
      title={isRenaming ? "Rename filter" : "Save filter"}
      name={known?.name}
      action={(typed) => (isRenaming ? "Rename" : isKnownName(typed) ? "Update" : "Save")}
      note={noteFor}
      check={check}
      onSave={async (name) => {
        // With another name, the known filter stays as it is and a new one is added.
        const replaces = isRenaming || isKnownName(name);
        const id = await saveFilter(account, replaces ? known!.id : null, name, view);
        await announceLocal(account, "savedFilters");
        if (!isRenaming) onSaved({ id, name, view });
      }}
      onClose={onClose}
    />
  );
}
