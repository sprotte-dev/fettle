import { useEffect, useEffectEvent, useState } from "react";
import { loadIssue, loadTabs, readIssue } from "../backend";
import { announce, useAccount, useSaved } from "./saved";

/** Moving quickly through a list must not ask Jira for every issue on the way. */
export const SETTLED = 250;

/**
 * An issue with its details. Loads what is missing or outdated once it stays open. What the user
 * can change and the tabs of the fields are only loaded for `withForm`.
 */
export function useIssue(id: string, { withForm = false } = {}) {
  const account = useAccount();
  const { value: details, error } = useSaved({
    key: id,
    read: () => readIssue(account, id),
    isAffected: ({ issues }) => issues.includes(id) || issues.some((other) => isShown(other)),
  });
  /** Whether the page of the issue also shows this one. */
  function isShown(other: string): boolean {
    const { links = [], subtasks = [] } = details?.content ?? {};
    return links.some(({ issue }) => issue.id === other) || subtasks.some(({ id }) => id === other);
  }
  const isMissing =
    details &&
    (details.detailsFrom !== details.updated ||
      details.transitions === null ||
      // Older versions of Fettle have not saved these.
      !details.content?.fields ||
      details.transitions.some(({ optional }) => !optional));
  /** Names what has to be loaded, so that a newer version is loaded again. */
  const missing = isMissing ? `${id} ${details.updated}` : undefined;
  const [tried, setTried] = useState<{ missing: string; error?: string }>();
  const hasFailed = missing !== undefined && tried?.missing === missing;

  const load = useEffectEvent(async (missing: string, isCurrent: () => boolean) => {
    let error: string | undefined;
    try {
      await loadIssue(account, id);
      await announce(account, { issues: [id], lists: [], projects: false });
    } catch (reason) {
      error = String(reason);
    }
    if (isCurrent()) setTried({ missing, error });
  });

  useEffect(() => {
    if (missing === undefined || hasFailed) return;
    let isCurrent = true;
    const timer = setTimeout(() => load(missing, () => isCurrent), SETTLED);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [missing, hasFailed]);

  // Nothing on the page is missing without it, so nobody has to know when this fails.
  const { form, rights, deletable } = details?.content ?? {};
  const lacksForm = !form || form.isGeneral || !rights || !deletable;
  const needsForm = withForm && details && !isMissing && lacksForm;
  useEffect(() => {
    if (!needsForm) return;
    const timer = setTimeout(async () => {
      try {
        await loadIssue(account, id);
        await announce(account, { issues: [id], lists: [], projects: false });
      } catch {
        // It is asked for again when the issue is opened the next time.
      }
    }, SETTLED);
    return () => clearTimeout(timer);
  }, [account, id, needsForm]);

  // Jira takes a while to tell, so nothing waits for it.
  const needsTabs = withForm && details && !isMissing;
  useEffect(() => {
    if (!needsTabs) return;
    const timer = setTimeout(() => loadTabs(account, id).catch(() => {}), SETTLED);
    return () => clearTimeout(timer);
  }, [account, id, needsTabs]);

  return {
    /** `null` when the issue is no longer saved. */
    details,
    error,
    isLoading: missing !== undefined && !hasFailed,
    /** Why the details are still missing or outdated. */
    loadError: hasFailed ? (tried.error ?? "Jira has not sent them yet.") : undefined,
    retry: () => setTried(undefined),
  };
}
