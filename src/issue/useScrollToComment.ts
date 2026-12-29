import { useLayoutEffect, type RefObject } from "react";

/** Between the top of the page and a comment that is too long to be in the middle. */
const MARGIN = 16;

/**
 * Brings the comment into the middle of the page as soon as it is there, and keeps it there while
 * something above it is still loading, until the user scrolls or starts to write.
 */
export function useScrollToComment(
  scroller: RefObject<HTMLElement | null>,
  wanted: { id: string } | undefined,
) {
  useLayoutEffect(() => {
    if (!wanted) return;
    const page = scroller.current!;
    let { scrollTop, scrollHeight } = page;
    // It also reports the first size, before anything is drawn.
    const observer = new ResizeObserver(() => {
      const comment = page.querySelector(`[data-comment="${CSS.escape(wanted.id)}"]`);
      if (comment) {
        const { top, height } = comment.getBoundingClientRect();
        const space = Math.max((page.clientHeight - height) / 2, MARGIN);
        page.scrollTop += top - page.getBoundingClientRect().top - space;
      }
      ({ scrollTop, scrollHeight } = page);
    });
    observer.observe(page.firstElementChild!);

    function onScroll() {
      // `Comments` also scrolls when it adds older ones, which the observer reports only after this.
      if (page.scrollHeight !== scrollHeight) return;
      if (Math.abs(page.scrollTop - scrollTop) > 1) observer.disconnect();
    }
    function onFocus({ target }: FocusEvent) {
      if (target !== page) observer.disconnect();
    }
    page.addEventListener("scroll", onScroll);
    page.addEventListener("focusin", onFocus);
    return () => {
      observer.disconnect();
      page.removeEventListener("scroll", onScroll);
      page.removeEventListener("focusin", onFocus);
    };
  }, [scroller, wanted]);
}
