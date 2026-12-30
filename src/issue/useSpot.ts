import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { Spot } from "../shell/history";

/** Between the top of the page and a comment that is too long to be in the middle. */
const MARGIN = 16;

/** Where the texts begin. What is new comes before them, but only once. */
function startOf(page: HTMLElement) {
  const content = page.firstElementChild as HTMLElement;
  return content.querySelector<HTMLElement>(".issue-body")!.offsetTop - content.offsetTop;
}

export function saveSpot(page: HTMLElement, spot: Spot) {
  spot.top = page.scrollTop > 0 ? page.scrollTop - startOf(page) : -Infinity;
}

/**
 * Starts the page where the user has left it, or else brings the wanted comment into the middle as
 * soon as it is there. Keeps it there while something above it is still loading, until the user
 * scrolls, clicks or starts to write. Remembers where the user is from then on. Returns a function
 * that lets go of the place, for keys that go elsewhere on the page.
 */
export function useSpot(
  scroller: RefObject<HTMLElement | null>,
  spot: Spot,
  wanted: { id: string } | undefined,
  /** Whether the page has any content yet. */
  isShown: boolean,
) {
  const letGo = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    const page = scroller.current!;
    page.scrollTop = 0;
    if (!isShown) return;

    const isReturning = spot.top !== undefined;
    let isKept = isReturning || wanted !== undefined;
    let { scrollTop, scrollHeight } = page;
    function place() {
      const comment = wanted && page.querySelector(`[data-comment="${CSS.escape(wanted.id)}"]`);
      if (isReturning) {
        page.scrollTop = Math.max(0, startOf(page) + spot.top!);
      } else if (comment) {
        const { top, height } = comment.getBoundingClientRect();
        const space = Math.max((page.clientHeight - height) / 2, MARGIN);
        page.scrollTop += top - page.getBoundingClientRect().top - space;
        saveSpot(page, spot);
      }
      ({ scrollTop, scrollHeight } = page);
    }
    // It also reports the first size, before anything is drawn.
    const observer = new ResizeObserver(place);
    if (isKept) {
      place();
      observer.observe(page.firstElementChild!);
    }

    function release() {
      isKept = false;
      observer.disconnect();
    }
    letGo.current = release;
    function onScroll() {
      if (isKept) {
        // `Activity` also scrolls when it adds older ones, which the observer reports only after this.
        if (page.scrollHeight !== scrollHeight) return;
        if (Math.abs(page.scrollTop - scrollTop) <= 1) return;
        release();
      }
      saveSpot(page, spot);
    }
    function onFocus({ target }: FocusEvent) {
      if (target !== page) release();
    }
    page.addEventListener("scroll", onScroll);
    page.addEventListener("focusin", onFocus);
    page.addEventListener("pointerdown", release);
    return () => {
      observer.disconnect();
      page.removeEventListener("scroll", onScroll);
      page.removeEventListener("focusin", onFocus);
      page.removeEventListener("pointerdown", release);
    };
  }, [scroller, spot, wanted, isShown]);
  return useCallback(() => letGo.current?.(), []);
}
