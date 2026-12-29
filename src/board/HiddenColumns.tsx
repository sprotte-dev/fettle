import { tip } from "../shared/Tooltip";
import type { Drop } from "./BoardColumn";
import type { FilledColumn } from "./columns";

interface Props {
  columns: FilledColumn[];
  dropOn: (column: number) => Drop | undefined;
}

/** Lists the hidden columns at the end of the board. A click shows one, and a card can be dropped. */
export function HiddenColumns({ columns, dropOn }: Props) {
  return (
    <section className="hidden-columns" role="group" aria-label="Hidden columns">
      <h2 className="muted">Hidden</h2>
      {columns.map(({ column, issues, isHidden }, index) => {
        if (!isHidden) return;
        const drop = dropOn(index);
        return (
          <button
            key={index}
            type="button"
            aria-label={`Show ${column.name}, ${issues.length}`}
            data-column={index}
            data-toggle-column
            data-drop={drop}
            {...tip(`Show ${column.name}`)}
          >
            <span className="name">{column.name}</span>
            <span className="muted">{drop === "browser" ? "Opens in Jira" : issues.length}</span>
          </button>
        );
      })}
    </section>
  );
}
