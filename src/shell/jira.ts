import { useEffect, useEffectEvent, useState } from "react";
import type { ProjectChoice } from "../backend";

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
  // The name of the site can look like a key.
  const path = query.match(/:\/\/[^/]*\/(.*)/)?.[1];
  const words = (path ?? query).split(/[^\w-]+/);
  const key = words.find((word) => /^[a-z]\w+-\d+$/i.test(word))?.toUpperCase();
  if (!key || path !== undefined || projects.length === 0) return key;
  return projects.some((project) => key.startsWith(`${project.key}-`)) ? key : undefined;
}
