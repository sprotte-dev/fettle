import { useMemo, useState, type ReactNode } from "react";
import {
  chooseField,
  type FieldType,
  type ListField,
  type ProjectChoice,
  type SyncStatus,
} from "../backend";
import { OWN_FIELDS, PARENT, useMainFields } from "../shared/mainFields";
import { Picker } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import { useAccount } from "../shared/saved";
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
  /** All fields of the site that lists can show. Missing while they are read. */
  fields: ListField[] | undefined;
  /** Why they could not be read. */
  loadError?: string;
  /** Every project of the site. */
  projects: ProjectChoice[] | undefined;
  sync: SyncStatus | undefined;
  anchor?: Anchor;
  onClose: () => void;
}

/** Decides which fields lists and boards show. */
export function ListFieldsPicker({ fields, loadError, ...props }: Props) {
  const account = useAccount();
  const [error, setError] = useState<string>();
  const first = useInitiallyChosen(fields);
  const sorted = useMemo(
    () => fields?.toSorted((a, b) => Number(first.has(b.id)) - Number(first.has(a.id))),
    [fields, first],
  );
  return (
    <FieldsPicker
      {...props}
      label="Choose fields for lists"
      note="They appear in rows and on cards, and you can filter, sort and group by them."
      fields={sorted}
      error={error ?? loadError}
      onQuery={() => setError(undefined)}
      onToggle={({ id, isChosen }) =>
        chooseField(account, id, !isChosen).catch((error) => setError(String(error)))
      }
    />
  );
}

/** Decides which fields an issue shows below its title. */
export function MainFieldsPicker({ fields = [], loadError, ...props }: Props) {
  const { ids, isStandard, toggle, reset } = useMainFields();
  // Every choice stays in its place until the next time.
  const [before] = useState(ids);
  const place = (id: string) => (before.includes(id) ? before.indexOf(id) : before.length);
  const isOther = ({ id }: ListField) => id !== PARENT && !OWN_FIELDS.some((own) => own.id === id);
  const all = [
    ...OWN_FIELDS.map((field) => ({ ...field, projectId: null })),
    ...fields.filter(isOther),
  ]
    .map((field) => ({ ...field, isChosen: ids.includes(field.id) }))
    .sort((a, b) => place(a.id) - place(b.id));
  return (
    <FieldsPicker
      {...props}
      label="Choose main fields"
      // Without the fields of the site, there are still those of every issue.
      note={
        loadError ??
        "They appear below the title of an issue, in the order in which you choose them."
      }
      fields={all}
      onToggle={({ id }) => toggle(id)}
      footer={
        !isStandard && (
          <p className="note">
            <button
              type="button"
              onClick={(event) => {
                // The button is gone afterwards, and the keys belong to the text field.
                event.currentTarget.closest("dialog")!.querySelector("input")!.focus();
                reset();
              }}
            >
              Back to the standard
            </button>
          </p>
        )
      }
    />
  );
}

interface FieldsPickerProps extends Omit<Props, "loadError"> {
  label: string;
  note: string;
  error?: string;
  onQuery?: () => void;
  onToggle: (field: ListField) => void;
  footer?: ReactNode;
}

/** Stays open, so that several can be chosen. */
function FieldsPicker({ fields, projects, sync, onToggle, ...props }: FieldsPickerProps) {
  const choices = useMemo(() => {
    const counts = countNames(fields ?? []);
    const projectNames = new Map(projects?.map(({ id, name }) => [id, name]));
    const hintFor = ({ name, type, projectId }: ListField) => {
      const project = projectId && projectNames.get(projectId);
      // Only the type tells apart what has the same name everywhere.
      const kind = counts.get(name)! > 1 ? (TYPES[type] ?? "Choice") : undefined;
      return [kind, project && `only in ${project}`].filter(Boolean).join(", ") || undefined;
    };
    return fields?.map((field) => ({
      id: field.id,
      label: field.name,
      hint: hintFor(field),
      isChosen: field.isChosen,
      value: field,
    }));
  }, [fields, projects]);
  return (
    <Picker
      {...props}
      placeholder="Which fields?"
      choices={choices}
      empty={sync?.error ?? "The fields of your site are still loading"}
      onChoose={onToggle}
    />
  );
}
