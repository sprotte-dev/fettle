import { useState } from "react";
import { useStored } from "../shared/saved";

export const VIEWS = ["all", "comments", "history"] as const;
export type ActivityView = (typeof VIEWS)[number];

/** What the user wants to see below every issue. A wanted comment is shown in any case. */
export function useActivityView(wanted: { id: string } | undefined) {
  const [stored, store] = useStored("activity");
  /** The wanted comment that the user has left for something else. */
  const [left, setLeft] = useState<{ id: string }>();
  const chosen = VIEWS.find((view) => view === stored) ?? "comments";
  const view = chosen === "history" && wanted && wanted !== left ? "comments" : chosen;

  function show(view: ActivityView) {
    setLeft(wanted);
    store(view);
  }
  return {
    view,
    show,
    showNext: () => show(VIEWS[(VIEWS.indexOf(view) + 1) % VIEWS.length]),
  };
}
