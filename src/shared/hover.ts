import { useEffect, useLayoutEffect, useState } from "react";

const last = { x: NaN, y: NaN, time: NaN, isReal: false };

/** Browsers also report a move when something scrolls or opens under a resting mouse. */
export function isRealMove({ screenX: x, screenY: y, timeStamp: time }: MouseEvent) {
  // Several parts of the window can ask about the same event.
  if (time !== last.time) Object.assign(last, { x, y, time, isReal: x !== last.x || y !== last.y });
  return last.isReal;
}

/**
 * Marks the page while the mouse is in use. Styles for hovered rows ask for `:root[data-mouse]`, so
 * that rows moving under the mouse do not light up.
 */
export function useMouseMark() {
  useEffect(() => {
    const { dataset } = document.documentElement;
    const mark = (event: PointerEvent) => {
      if (isRealMove(event)) dataset.mouse = "";
    };
    const unmark = () => delete dataset.mouse;
    window.addEventListener("pointermove", mark, true);
    window.addEventListener("keydown", unmark, true);
    window.addEventListener("scroll", unmark, true);
    return () => {
      window.removeEventListener("pointermove", mark, true);
      window.removeEventListener("keydown", unmark, true);
      window.removeEventListener("scroll", unmark, true);
    };
  }, []);
}

/**
 * The element matching the selector that the mouse rests on for `delay` ms. A click, a key or
 * scrolling ends it until the mouse moves on to another element. So does removing the element.
 */
export function useHover(selector: string, delay: number) {
  const [hovered, setHovered] = useState<Element>();

  useEffect(() => {
    let current: Element | null = null;
    let timer: number | undefined;
    function hide() {
      clearTimeout(timer);
      setHovered(undefined);
    }
    function onMove(event: PointerEvent) {
      if (!isRealMove(event)) return;
      const element = event.target instanceof Element ? event.target.closest(selector) : null;
      if (element === current) return;
      hide();
      current = element;
      if (element) timer = window.setTimeout(() => setHovered(element), delay);
    }
    function onLeave() {
      current = null;
      hide();
    }
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerdown", hide, true);
    window.addEventListener("keydown", hide, true);
    window.addEventListener("scroll", hide, true);
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("keydown", hide, true);
      window.removeEventListener("scroll", hide, true);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, [selector, delay]);

  // A sync can remove it, and then nothing could be placed next to it.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (hovered && !hovered.isConnected) setHovered(undefined);
  });

  return hovered;
}
