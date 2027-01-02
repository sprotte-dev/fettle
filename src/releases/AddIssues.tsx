import { useState } from "react";
import { openIssue, type Issue, type ProjectChoice, type Release } from "../backend";
import { useIssueSearch } from "../issue/useIssueSearch";
import { useList } from "../lists/useList";
import { MOST_ROWS, Picker } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import { saveEdit, useAccount } from "../shared/saved";
import { StatusIcon } from "../shared/StatusIcon";
import { fixVersionsEdit } from "./fixVersions";

interface Props {
  release: Release;
  /** As it is now. Missing when Fettle does not have it any more. */
  project: ProjectChoice | undefined;
  anchor?: Anchor;
  /** Also runs when the picker is closed already. */
  onFail: (text: string) => void;
  onClose: () => void;
}

/** Stays open, so that several issues can be added. Every choice counts at once. */
export function AddIssues({ release, project, anchor, onFail, onClose }: Props) {
  const { id, name } = release;
  // Someone else can archive or delete it meanwhile.
  const isOpen = project?.releases.some((other) => other.id === id && !other.isArchived);
  const account = useAccount();
  const { value: list, error: listError } = useList({ kind: "release", id });
  const [query, setQuery] = useState("");
  const search = useIssueSearch(query, project);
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
      const issueId = await openIssue(account, issue.key);
      await saveEdit(account, issueId, await fixVersionsEdit(account, [release], []));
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
  // Without it, one with a longer number would be a wrong guess.
  const shown = isLoaded ? (isFound ? choices : []) : undefined;

  return (
    <Picker
      label={`Add issues to ${name}`}
      anchor={anchor}
      width={400}
      choices={shown}
      find={() => shown}
      onQuery={(query) => {
        setError(undefined);
        setQuery(query);
      }}
      error={
        isOpen
          ? // Without the list, nobody can see what is in the release already.
            (listError ?? search.error ?? error ?? (isFound ? undefined : search.jiraError))
          : `${name} cannot get issues any more.`
      }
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
