import { useState, type FormEvent } from "react";
import { deleteFilter, saveFilter, type FilterView, type SavedFilter } from "../backend";
import { Confirm } from "../shared/Confirm";
import { Popover } from "../shared/Popover";
import { announceLocal } from "../shared/saved";
import "../shared/Sheet.css";

/** What the user wants to do with a saved filter. */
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
  if (task.kind === "delete") {
    const { filter } = task;
    return (
      <Confirm
        title={`Delete "${filter.name}"?`}
        text="Only the filter is deleted. Its issues stay."
        action="Delete"
        onConfirm={async () => {
          await deleteFilter(filter.id);
          onDeleted(filter);
          await announceLocal("savedFilters");
        }}
        onClose={onClose}
      />
    );
  }
  return <NameDialog task={task} filters={filters} onSaved={onSaved} onClose={onClose} />;
}

interface NameProps extends Pick<Props, "filters" | "onSaved" | "onClose"> {
  task: Exclude<FilterTask, { kind: "delete" }>;
}

function NameDialog({ task, filters, onSaved, onClose }: NameProps) {
  const known = task.kind === "rename" ? task.filter : task.current;
  const [name, setName] = useState(known?.name ?? "");
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const title = task.kind === "rename" ? "Rename filter" : "Save filter";

  const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const isKnownName = known !== undefined && isSame(name.trim(), known.name);
  /** With another name, the known filter stays as it is and a new one is added. */
  const replaces = task.kind === "rename" || isKnownName;

  async function save(event: FormEvent) {
    event.preventDefault();
    const typed = name.trim();
    if (!typed || isBusy) return;
    const taken = filters.find((filter) => isSame(filter.name, typed));
    if (taken && taken.id !== known?.id) {
      return setError("Another filter has this name already.");
    }
    setBusy(true);
    try {
      const view = task.kind === "rename" ? task.filter.view : task.view;
      const id = await saveFilter(replaces ? known!.id : null, typed, view);
      await announceLocal("savedFilters");
      onClose();
      if (task.kind === "save") onSaved({ id, name: typed, view });
    } catch (error) {
      setError(String(error));
      setBusy(false);
    }
  }

  return (
    <Popover label={title} className="sheet" isForm onClose={onClose}>
      <form className="question" onSubmit={save}>
        <h1>{title}</h1>
        <div className="field">
          <label htmlFor="filter-name">Name</label>
          <input
            id="filter-name"
            autoComplete="off"
            spellCheck={false}
            value={name}
            onFocus={(event) => event.target.select()}
            onChange={(event) => {
              setName(event.target.value);
              setError(undefined);
            }}
          />
        </div>
        {error !== undefined && (
          <p className="problem" role="alert">
            {error}
          </p>
        )}
        {task.kind === "save" && known && (
          <p className="muted">
            {isKnownName ? "This replaces the saved filter." : "This saves another filter."}
          </p>
        )}
        <div className="buttons">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" aria-disabled={isBusy || !name.trim()}>
            {task.kind === "rename" ? "Rename" : isKnownName ? "Update" : "Save"}
          </button>
        </div>
      </form>
    </Popover>
  );
}
