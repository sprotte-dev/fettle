import { useState } from "react";

const NO_CHOSEN = new Set<string>();

/** Chosen entries come first once they load, then stay in place while the user chooses. */
export function useInitiallyChosen(entries?: { id: string; isChosen: boolean }[]) {
  const [first, setFirst] = useState<Set<string>>();
  if (!first && entries?.length) {
    setFirst(new Set(entries.filter(({ isChosen }) => isChosen).map(({ id }) => id)));
  }
  return first ?? NO_CHOSEN;
}
