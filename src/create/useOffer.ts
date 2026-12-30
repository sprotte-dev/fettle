import { useEffect, useEffectEvent, useState } from "react";
import { useChanged } from "../shared/saved";

interface Offer<T> {
  key: string;
  value?: T;
  /** Why Jira could not be asked. The value is what Fettle remembers. */
  error?: string;
}

/**
 * What Jira offers for a new issue: at once what Fettle remembers, then what Jira has now. Without
 * a `key`, there is nothing to ask for.
 */
export function useOffer<T>(
  key: string | undefined,
  read: () => Promise<T | null>,
  load: () => Promise<T>,
) {
  const [offer, setOffer] = useState<Offer<T>>();
  const [attempt, setAttempt] = useState(0);
  const current = offer?.key === key ? offer : undefined;

  const run = useEffectEvent(async (key: string, isCurrent: () => boolean) => {
    const saved = current?.value ?? (await read().catch(() => null)) ?? undefined;
    if (!isCurrent()) return;
    // After a failure, the reason stays until Jira answers.
    if (saved !== undefined && !current) setOffer({ key, value: saved });
    const next = await load().then(
      (value) => ({ key, value }),
      (error) => ({ key, value: saved, error: String(error) }),
    );
    if (isCurrent()) setOffer(next);
  });

  useEffect(() => {
    if (key === undefined) return;
    let isLatest = true;
    void run(key, () => isLatest);
    return () => {
      isLatest = false;
    };
  }, [key, attempt]);

  // A sync is a good sign that Jira can be reached again.
  useChanged(() => {
    if (current?.error !== undefined) setAttempt((attempt) => attempt + 1);
  });

  return { value: current?.value, error: current?.error };
}
