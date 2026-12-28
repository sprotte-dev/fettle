import type { RefObject } from "react";
import { toDocument } from "../shared/plainText";

interface Props {
  value: string;
  onChange: (value: string) => void;
  isReadOnly: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
}

// Everything that knows how a description is written is in this file, so that another editor can
// take its place.
export function DescriptionField({ value, onChange, isReadOnly, field }: Props) {
  return (
    <textarea
      ref={field}
      className="description"
      rows={4}
      aria-label="Description"
      placeholder="Description"
      readOnly={isReadOnly}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** What Jira gets. `null` when there is nothing in it. */
export const toBody = (value: string) => toDocument(value.trimEnd());
