import { useMemo, useState } from "react";
import {
  chooseField,
  type FieldType,
  type ListField,
  type ProjectChoice,
  type SyncStatus,
} from "../backend";
import { Picker } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import { useInitiallyChosen } from "./jira";

const TYPES: Partial<Record<FieldType, string>> = {
  text: "Text",
  number: "Number",
  date: "Date",
  dateTime: "Date and time",
  url: "Link",
  person: "Person",
  people: "People",
  labels: "Labels",
  group: "Group",
  groups: "Groups",
};

function countNames(fields: ListField[]) {
  const counts = new Map<string, number>();
  for (const { name } of fields) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

/** Adds the project or type to the names that several of the fields have. */
export function withDistinctNames(fields: ListField[], projects: ProjectChoice[] = []) {
  const counts = countNames(fields);
  return fields.map((field) => {
    if (counts.get(field.name) === 1) return field;
    const project = projects.find(({ id }) => id === field.projectId)?.key;
    const isAlone = !fields.some(
      ({ id, name, projectId }) =>
        id !== field.id && name === field.name && projectId === field.projectId,
    );
    const hints = project && isAlone ? [project] : [TYPES[field.type] ?? "Choice", project];
    return { ...field, name: `${field.name} (${hints.filter(Boolean).join(", ")})` };
  });
}

interface Props {
  /** All fields that lists can show. Missing while they are read. */
  fields: ListField[] | undefined;
  /** Why they could not be read. */
  loadError?: string;
  /** Every project of the site. */
  projects: ProjectChoice[] | undefined;
  sync: SyncStatus | undefined;
  anchor?: Anchor;
  onClose: () => void;
}

/** Decides which fields lists and boards show. Stays open, so that several can be chosen. */
export function ListFieldsPicker({ fields, loadError, projects, sync, anchor, onClose }: Props) {
  const [error, setError] = useState<string>();
  const first = useInitiallyChosen(fields);
  const choices = useMemo(() => {
    const counts = countNames(fields ?? []);
    const projectNames = new Map(projects?.map(({ id, name }) => [id, name]));
    const hintFor = ({ name, type, projectId }: ListField) => {
      const project = projectId && projectNames.get(projectId);
      // Only the type tells apart what has the same name everywhere.
      const kind = counts.get(name)! > 1 ? (TYPES[type] ?? "Choice") : undefined;
      return [kind, project && `only in ${project}`].filter(Boolean).join(", ") || undefined;
    };
    return fields
      ?.map((field) => ({
        id: field.id,
        label: field.name,
        hint: hintFor(field),
        isChosen: field.isChosen,
        value: field,
      }))
      .sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)));
  }, [fields, projects, first]);
  return (
    <Picker
      label="Choose fields for lists"
      placeholder="Which fields?"
      anchor={anchor}
      choices={choices}
      onQuery={() => setError(undefined)}
      error={error ?? loadError}
      note="They appear in rows and on cards, and you can filter, sort and group by them."
      empty={sync?.error ?? "The fields of your site are still loading"}
      onChoose={({ id, isChosen }) =>
        chooseField(id, !isChosen).catch((error) => setError(String(error)))
      }
      onClose={onClose}
    />
  );
}
