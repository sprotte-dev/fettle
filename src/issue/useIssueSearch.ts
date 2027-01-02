import { use } from "react";
import { findInJira, searchIssues, type Issue, type ProjectChoice } from "../backend";
import { useIssueChoices } from "../shared/pickers";
import { useAccount } from "../shared/saved";
import { findTarget, leadsTo, SiteContext } from "../shared/urls";
import { SHORTEST_QUERY, useJira } from "../shared/useJira";

/**
 * Finds saved issues first and then those that only Jira has, like the search does. With a project,
 * only its issues.
 */
export function useIssueSearch(query: string, inProject?: ProjectChoice) {
  const account = useAccount();
  const site = use(SiteContext);
  const { key, elsewhere } = findTarget(query, inProject ? [inProject] : [], site);
  // Nothing contains a whole link.
  const text = elsewhere ? "" : key && query.includes("://") ? key : query.trim();
  const { shown, error } = useIssueChoices(query, async () =>
    elsewhere ? [] : searchIssues(account, text),
  );
  const jira = useJira(text, (text) => findInJira(account, text, inProject?.id));

  const isInProject = ({ project }: Issue) => !inProject || project?.id === inProject.id;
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
    error: elsewhere ? leadsTo(elsewhere) : error,
    jiraError: jira?.error,
  };
}
