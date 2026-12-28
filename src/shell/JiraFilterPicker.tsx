import { useMemo, useState } from "react";
import { chooseFilter, findFilters, type FilterChoice, type SyncStatus } from "../backend";
import { findChoices, Picker, type Choice } from "../shared/Picker";
import { SHORTEST_QUERY, useJira } from "./jira";

interface Props {
  /** The favourites and the chosen ones. Missing while they are read. */
  filters: FilterChoice[] | undefined;
  sync: SyncStatus | undefined;
  onClose: () => void;
}

/**
 * Decides which filters from Jira are lists in Fettle. Shows the favourites, and all others once
 * something is typed. Stays open, so that several can be chosen.
 */
export function JiraFilterPicker({ filters, sync, onClose }: Props) {
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const jira = useJira(query.trim(), findFilters);
  /** Chosen filters come first, but none moves while the user is choosing. */
  const [first] = useState(
    () => new Set(filters?.filter(({ isChosen }) => isChosen).map(({ id }) => id)),
  );
  const choices = useMemo(
    () => filters?.map(toChoice).sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id))),
    [filters, first],
  );

  /** What is saved comes first, so that nothing moves when Jira answers. */
  function find(query: string) {
    if (!choices) return;
    const known = new Set(choices.map(({ id }) => id));
    const more = jira?.found?.filter(({ id }) => !known.has(id)) ?? [];
    return [...findChoices(choices, query), ...more.map(toChoice)];
  }

  return (
    <Picker
      label="Choose Jira filters"
      choices={choices}
      find={find}
      onQuery={setQuery}
      error={error}
      note={noteFor(query.trim(), jira)}
      empty={sync?.error ?? "You have no favourite filters in Jira. Type a name to find others."}
      onChoose={(filter) =>
        chooseFilter(filter, !filter.isChosen).catch((error) => setError(String(error)))
      }
      onClose={onClose}
    />
  );
}

const toChoice = (filter: FilterChoice): Choice<FilterChoice> => ({
  id: filter.id,
  label: filter.name,
  isChosen: filter.isChosen,
  value: filter,
});

function noteFor(query: string, jira: { error?: string } | undefined) {
  if (query.length < SHORTEST_QUERY) return "Type a name to search all filters in Jira";
  if (!jira) return "Searching all filters in Jira";
  return jira.error && `Jira could not be searched: ${jira.error}`;
}
