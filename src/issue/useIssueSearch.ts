import { findInJira, searchIssues, type Issue } from "../backend";
import { useIssueChoices } from "../shared/pickers";
import { SHORTEST_QUERY, useJira } from "../shared/useJira";
import { findKey } from "../shell/jira";

/** Finds saved issues first and then those that only Jira has, like the search does. */
export function useIssueSearch(query: string, projectId?: string) {
  const key = findKey(query, []);
  // Nothing contains a whole link.
  const text = key && query.includes("://") ? key : query.trim();
  const { shown, error } = useIssueChoices(query, () => searchIssues(text));
  const jira = useJira(text, (text) => findInJira(text, projectId));

  const isInProject = ({ project }: Issue) => !projectId || project?.id === projectId;
  const saved = (shown?.issues ?? []).filter(isInProject);
  const isSaved = ({ id }: Issue) => saved.some((other) => other.id === id);
  const more = (jira?.found ?? []).filter((other) => isInProject(other) && !isSaved(other));
  return {
    /** Of an issue that was typed or pasted. */
    key,
    issues: [...saved, ...more],
    /** The results can still belong to what was typed before. */
    isCurrent: shown?.query === query,
    isLoading: !shown,
    isAskingJira: text.length >= SHORTEST_QUERY && !jira,
    error,
    jiraError: jira?.error,
  };
}
