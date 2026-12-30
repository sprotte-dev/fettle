import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Scrolls to the selected card when another one is selected, and whenever `reveal` changes. Cards
 * that come back to the screen stay where the user has left them.
 */
export function useReveal(
  selectedId: string | undefined,
  reveal: unknown,
  { isBack, scrollToSelected }: { isBack: boolean; scrollToSelected: () => void },
) {
  const shown = useRef(isBack ? { selectedId, reveal } : undefined);
  const scroll = useEffectEvent(scrollToSelected);
  useEffect(() => {
    if (selectedId === shown.current?.selectedId && reveal === shown.current?.reveal) return;
    shown.current = { selectedId, reveal };
    scroll();
  }, [selectedId, reveal]);
}
