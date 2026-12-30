import { useLayoutEffect, type RefObject } from "react";
import type { Spot } from "../shell/history";

/** Between the top of the page and a comment that is too long to be in the middle. */
const MARGIN = 16;

/**
 * Starts the page where the user has left it, or brings the wanted comment into the middle as soon
 * as it is there. Keeps it there while something above it is still loading, until the user scrolls
 * or starts to write. Remembers where the user is from then on.
 */
export function useSpot(
  scroller: RefObject<HTMLElement | null>,
  spot: Spot,
  wanted: { id: string } | undefined,
) {
  useLayoutEffect(() => {
    const page = scroller.current!;
    page.scrollTop = spot.top ?? 0;
    let { scrollTop, scrollHeight } = page;
    let isKept = wanted !== undefined || Boolean(spot.top);

    // It also reports the first size, before anything is drawn.
    const observer = new ResizeObserver(() => {
      if (!wanted) page.scrollTop = spot.top ?? 0;
      const comment = wanted && page.querySelector(`[data-comment="${CSS.escape(wanted.id)}"]`);
      if (comment) {
        const { top, height } = comment.getBoundingClientRect();
        const space = Math.max((page.clientHeight - height) / 2, MARGIN);
        page.scrollTop += top - page.getBoundingClientRect().top - space;
        spot.top = page.scrollTop;
      }
      ({ scrollTop, scrollHeight } = page);
    });
    if (isKept) observer.observe(page.firstElementChild!);

    function release() {
      isKept = false;
      observer.disconnect();
    }
    function onScroll() {
      if (isKept) {
        // `Comments` also scrolls when it adds older ones, which the observer reports only after this.
        if (page.scrollHeight !== scrollHeight) return;
        if (Math.abs(page.scrollTop - scrollTop) <= 1) return;
        release();
      }
      spot.top = page.scrollTop;
    }
    function onFocus({ target }: FocusEvent) {
      if (target !== page) release();
    }
    page.addEventListener("scroll", onScroll);
    page.addEventListener("focusin", onFocus);
    return () => {
      observer.disconnect();
      page.removeEventListener("scroll", onScroll);
      page.removeEventListener("focusin", onFocus);
    };
  }, [scroller, spot, wanted]);
}
