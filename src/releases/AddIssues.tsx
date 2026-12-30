import { useState } from "react";
import { listFields, openIssue, type Issue, type Release } from "../backend";
import { useIssueSearch } from "../issue/useIssueSearch";
import { useList } from "../lists/useList";
import { MOST_ROWS, Picker } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import { saveEdit, useAccount } from "../shared/saved";
import { StatusIcon } from "../shared/StatusIcon";

const FIX_VERSIONS = "fixVersions";

interface Props {
  release: Release;
  anchor?: Anchor;
  /** Also runs when the picker is closed already. */
  onFail: (text: string) => void;
  onClose: () => void;
}

/** Stays open, so that several issues can be added. Every choice counts at once. */
export function AddIssues({ release, anchor, onFail, onClose }: Props) {
  const { id, name, projectId } = release;
  const account = useAccount();
  const { value: list } = useList({ kind: "release", id });
  const [query, setQuery] = useState("");
  const search = useIssueSearch(query, projectId);
  const [error, setError] = useState<string>();
  /** All that were chosen here stay in sight. */
  const [chosen, setChosen] = useState<string[]>([]);
  /** Those that the list does not have yet. Afterwards only the list counts: Jira can refuse one. */
  const [pending, setPending] = useState<string[]>([]);

  async function add(issue: Issue) {
    setError(undefined);
    setChosen((ids) => [...ids, issue.id]);
    setPending((ids) => [...ids, issue.id]);
    try {
      // One that only Jira has must be saved before it can change.
      const issueId = await openIssue(issue.key);
      const field = (await listFields()).find((field) => field.id === FIX_VERSIONS);
      await saveEdit(account, issueId, {
        field: "entries",
        value: {
          id: FIX_VERSIONS,
          name: field?.name ?? "Fix versions",
          type: "versions",
          added: [{ id, name }],
          removed: [],
        },
      });
    } catch (error) {
      setError(String(error));
      onFail(String(error));
    }
    setPending((ids) => ids.filter((id) => id !== issue.id));
  }

  const inRelease = new Set([...pending, ...(list?.issues ?? []).map((issue) => issue.id)]);
  const choices = search.issues
    .filter((issue) => query.trim() || chosen.includes(issue.id) || !inRelease.has(issue.id))
    // Whoever types a whole key means this issue and not one with a longer number.
    .sort((a, b) => Number(b.key === search.key) - Number(a.key === search.key))
    .slice(0, MOST_ROWS)
    .map((issue) => ({
      id: issue.id,
      label: `${issue.key} ${issue.summary}`,
      icon: <StatusIcon status={issue.status} />,
      isChosen: inRelease.has(issue.id),
      value: issue,
    }));
  // The issue with the typed key can be one that only Jira has.
  const isFound = search.key ? choices[0]?.value.key === search.key : choices.length > 0;
  const isLoaded = !search.isLoading && (isFound || !search.isAskingJira);

  return (
    <Picker
      label={`Add issues to ${name}`}
      anchor={anchor}
      width={400}
      choices={isLoaded ? choices : undefined}
      find={() => (isLoaded ? choices : undefined)}
      onQuery={(query) => {
        setError(undefined);
        setQuery(query);
      }}
      error={search.error ?? error ?? (isFound ? undefined : search.jiraError)}
      empty={
        query.trim()
          ? "Nothing matches"
          : "No other issue of this project is saved. Type to search Jira"
      }
      onChoose={(issue) => {
        // Never takes one out: until the list is loaded, nobody knows who has added it.
        if (search.isCurrent && !inRelease.has(issue.id)) void add(issue);
      }}
      onClose={onClose}
    />
  );
}
