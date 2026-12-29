import { useEffect, useEffectEvent, useState } from "react";
import type { ProjectChoice } from "../backend";

const NO_CHOSEN = new Set<string>();

/** Chosen entries come first once they load, then stay in place while the user chooses. */
export function useInitiallyChosen(entries?: { id: string; isChosen: boolean }[]) {
  const [first, setFirst] = useState<Set<string>>();
  if (!first && entries?.length) {
    setFirst(new Set(entries.filter(({ isChosen }) => isChosen).map(({ id }) => id)));
  }
  return first ?? NO_CHOSEN;
}

/** Jira is only asked once the user stops typing. */
const TYPING_PAUSE = 250;
/** Less would find almost everything. */
export const SHORTEST_QUERY = 2;

/** What `find` gets from Jira for the query. Missing until it has answered. */
export function useJira<T>(query: string, find: (query: string) => Promise<T[]>) {
  const [answer, setAnswer] = useState<{ query: string; found?: T[]; error?: string }>();
  const ask = useEffectEvent(find);
  useEffect(() => {
    if (query.length < SHORTEST_QUERY) return;
    let isCurrent = true;
    const timer = setTimeout(async () => {
      const answer = await ask(query).then(
        (found) => ({ query, found }),
        (error) => ({ query, error: String(error) }),
      );
      if (isCurrent) setAnswer(answer);
    }, TYPING_PAUSE);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [query]);
  return answer?.query === query ? answer : undefined;
}

/**
 * The key of an issue that the user has typed or pasted, also as a link. Rust reads it in the same
 * way when it opens the issue, see `find_key`. A word like "utf-8" only counts when there is such a
 * project.
 */
export function findKey(query: string, projects: ProjectChoice[]) {
  const keyIn = (text: string) =>
    text.split(/[^\w-]+/).find((word) => /^[a-z]\w+-\d+$/i.test(word))?.toUpperCase();
  // Prefer a linked issue, skipping site names that can look like keys.
  let key: string | undefined;
  for (const token of query.split(/\s+/)) {
    const [plain, ...links] = token.split("://");
    key ??= keyIn(plain);
    for (const link of links) {
      const linked = keyIn(link.replace(/^[^/?#]*/, ""));
      if (linked) return linked;
    }
  }
  if (!key || projects.length === 0) return key;
  return projects.some((project) => key.startsWith(`${project.key}-`)) ? key : undefined;
}
