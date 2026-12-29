import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { markEvents, type InboxItem, type NewsEvent } from "../backend";
import { useAccount } from "../shared/saved";
import { SETTLED } from "../shared/useIssue";

interface Visit {
  issueId: string;
  /** Every event that Fettle has shown since the issue is open. */
  known: string[];
  /** Those that were unread at first. */
  fresh: string[];
}

/**
 * What is new about the open issue. It counts as read once the issue stays open in front of the
 * user, but is still returned until they leave the issue. What they mark as unread stays unread.
 */
export function useNews(issueId: string, item: InboxItem | undefined): NewsEvent[] {
  const account = useAccount();
  const hasFocus = useSyncExternalStore(onFocusChange, () => document.hasFocus());
  const [last, setVisit] = useState<Visit>({ issueId, known: [], fresh: [] });
  const isSame = last.issueId === issueId;
  let visit = isSame ? last : { issueId, known: [], fresh: [] };
  const added = (item?.events ?? []).filter(({ id }) => !visit.known.includes(id));
  if (!isSame || added.length > 0) {
    const unread = added.filter(({ isRead }) => !isRead);
    visit = {
      issueId,
      known: [...visit.known, ...added.map(({ id }) => id)],
      fresh: unread.length > 0 ? [...visit.fresh, ...unread.map(({ id }) => id)] : visit.fresh,
    };
    setVisit(visit);
  }
  const { fresh } = visit;

  const marked = useRef(new Set<string>());
  const mark = useEffectEvent(() => {
    const ids = fresh.filter((id) => !marked.current.has(id));
    if (ids.length === 0) return;
    for (const id of ids) marked.current.add(id);
    // They stay unread when the database cannot be written.
    markEvents(account, ids, true).catch(() => {});
  });
  useEffect(() => {
    const { current } = marked;
    return () => current.clear();
  }, [issueId]);
  useEffect(() => {
    if (!hasFocus || fresh.length === 0) return;
    const timer = setTimeout(() => mark(), SETTLED);
    return () => clearTimeout(timer);
  }, [hasFocus, fresh]);

  return item?.events.filter(({ id }) => fresh.includes(id)) ?? [];
}

function onFocusChange(handle: () => void) {
  window.addEventListener("focus", handle);
  window.addEventListener("blur", handle);
  return () => {
    window.removeEventListener("focus", handle);
    window.removeEventListener("blur", handle);
  };
}
