import { useRef, useState } from "react";
import type { Shell } from "./actions";
import { useSaved } from "./saved";
import type { Saver } from "./saver";

interface Options<T> {
  key: string;
  read: () => Promise<T>;
  saver: Saver<T>;
  tell: Shell["tell"];
}

/** A setting of the account. Only this window changes it, so what it shows is always the latest. */
export function useSetting<T>({ key, read, saver, tell }: Options<T>) {
  const { value: saved, error } = useSaved({ key, read, isAffected: () => false });
  const [changed, setChanged] = useState<T>();
  const latest = useRef<T>(undefined);

  function change(change: (before: T) => T) {
    const before = latest.current ?? saved;
    // Saving now would lose what is not read yet.
    if (before === undefined) return;
    const next = change(before);
    latest.current = next;
    setChanged(next);
    tell(saver.save(next));
  }

  return { value: changed ?? saved, error, change };
}
