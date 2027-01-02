import type { ReactNode } from "react";
import type { Issue } from "../backend";
import { useActions, type Field } from "../shared/actions";
import { tip } from "../shared/Tooltip";

interface Props {
  field: Field;
  name: string;
  issue: Issue;
  /** What it says to a screen reader where the name is not next to it. */
  label?: string;
  children: ReactNode;
}

/** The value of a field that has a picker of its own. A click changes it. */
export function FieldButton({ field, name, issue, label, children }: Props) {
  const actions = useActions();
  return (
    <button
      type="button"
      data-field={field}
      aria-label={label}
      {...tip(`Change ${name.toLowerCase()}`, field)}
      onClick={(event) => actions.run(field, issue, event.currentTarget)}
    >
      {children}
    </button>
  );
}
