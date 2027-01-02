import { useMemo, useState } from "react";
import { chooseFilter, findFilters, type FilterChoice, type SyncStatus } from "../backend";
import { findChoices, Picker, type Choice } from "../shared/Picker";
import { useAccount } from "../shared/saved";
import { SHORTEST_QUERY, useJira } from "../shared/useJira";
import { useInitiallyChosen } from "./jira";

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
  const account = useAccount();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const jira = useJira(query.trim(), (query) => findFilters(account, query));
  /** The saved ones when the user typed last. Choosing changes them, which must not move any. */
  const [shown, setShown] = useState(filters);
  if (!shown && filters) setShown(filters);
  if (!query.trim() && shown?.length === 0 && filters?.length) setShown(filters);
  const first = useInitiallyChosen(filters);
  const toChoice = useMemo(() => {
    const saved = new Map(filters?.map((filter) => [filter.id, filter]));
    return ({ id, name }: FilterChoice): Choice<FilterChoice> => {
      const isChosen = saved.get(id)?.isChosen ?? false;
      return { id, label: name, isChosen, value: { id, name, isChosen } };
    };
  }, [filters]);
  const choices = useMemo(
    () => shown?.map(toChoice).sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id))),
    [shown, toChoice, first],
  );

  /** What is saved comes first, so that nothing moves when Jira answers. */
  function find(query: string) {
    if (!choices) return;
    const matches = findChoices(choices, query);
    const known = new Set(matches.map(({ id }) => id));
    const more = jira?.found?.filter(({ id }) => !known.has(id)) ?? [];
    return [...matches, ...more.map(toChoice)];
  }

  return (
    <Picker
      label="Choose Jira filters"
      choices={choices}
      find={find}
      onQuery={(query) => {
        setError(undefined);
        setQuery(query);
        setShown(filters);
      }}
      error={error}
      note={noteFor(query.trim(), jira)}
      empty={sync?.error ?? "You have no favourite filters in Jira. Type a name to find others."}
      onChoose={(filter) =>
        chooseFilter(account, filter, !filter.isChosen).catch((error) => setError(String(error)))
      }
      onClose={onClose}
    />
  );
}

function noteFor(query: string, jira: { error?: string } | undefined) {
  if (query.length < SHORTEST_QUERY) return "Type a name to search all filters in Jira";
  if (!jira) return "Searching all filters in Jira";
  return jira.error && `Jira could not be searched: ${jira.error}`;
}
