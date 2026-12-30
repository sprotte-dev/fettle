import type { ReactNode } from "react";

export interface FactProps {
  name: string;
  /** Left out where the line above the list has it already. */
  isInLine?: boolean;
  /** Whether the value needs a row for itself where two fields are next to each other. */
  isWide?: boolean;
  children: ReactNode;
}

/** A row in the list of fields. */
export function Fact({ name, isInLine, isWide, children }: FactProps) {
  return (
    <div className="fact" data-in-line={isInLine || undefined} data-wide={isWide || undefined}>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Stands for the value of an empty field. */
export const None = () => <span className="muted">None</span>;
