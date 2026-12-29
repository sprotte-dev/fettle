import { useEffect, useEffectEvent, useState } from "react";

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
