import { useEffect, useEffectEvent, type RefObject } from "react";
import { isActionKey } from "./actions";
import "./useDrag.css";

/** A click can move the mouse a little. */
const THRESHOLD = 4;
/** This close to an edge, it scrolls. */
const EDGE = 48;
/** Pixels per second right at the edge. */
const SPEED = 1200;

interface Options {
  /** Contains everything and scrolls. */
  area: RefObject<HTMLElement | null>;
  /** What follows the mouse. It has to exist after `onStart`. */
  ghost: RefObject<HTMLElement | null>;
  /** Finds what the user can drag, like the cards of a board. */
  handle: string;
  /** Finds what scrolls up and down inside of a target, instead of the whole area. */
  inner?: string;
  /** Where something would go that is dropped here. */
  findTarget: (x: number, y: number) => Element | null;
  /** Returns whether this can be dragged. */
  onStart: (handle: Element) => boolean;
  /** Without a target when the user has cancelled or dropped it elsewhere. */
  onEnd: (target?: Element) => void;
}

/**
 * Lets the user drag something to another place. Uses pointer events, because Tauri intercepts HTML5
 * drag and drop. The mouse moves the ghost and marks the target with `data-over` without rendering
 * anything in React.
 */
export function useDrag({ area, ghost, handle, inner, ...options }: Options) {
  const findTarget = useEffectEvent(options.findTarget);
  const onStart = useEffectEvent(options.onStart);
  const onEnd = useEffectEvent(options.onEnd);

  useEffect(() => {
    let press: { on: Element; pointer: number; x: number; y: number; rect: DOMRect } | undefined;
    let isDragging = false;
    /** The release of the mouse button also ends in a click, which must not open anything. */
    let ignoresClick = false;
    let clickTimer: number | undefined;
    let mouse = { x: 0, y: 0 };
    let over: Element | null = null;
    let frame = 0;
    let lastFrame: number | undefined;

    function onDown(event: PointerEvent) {
      clearTimeout(clickTimer);
      ignoresClick = false;
      // With Ctrl, it is a right-click on the Mac.
      if (event.button !== 0 || event.ctrlKey || !(event.target instanceof Element)) return;
      const on = event.target.closest(handle);
      if (!on || !area.current?.contains(on)) return;
      press = {
        on,
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        rect: on.getBoundingClientRect(),
      };
    }

    function onMove(event: PointerEvent) {
      if (!press) return;
      // Another button can keep the browser from reporting the release.
      if (!(event.buttons & 1)) return cancel();
      mouse = { x: event.clientX, y: event.clientY };
      if (!isDragging) {
        if (Math.hypot(mouse.x - press.x, mouse.y - press.y) < THRESHOLD) return;
        if (!onStart(press.on)) {
          press = undefined;
          return;
        }
        isDragging = ignoresClick = true;
        // The mouse can leave the window, and a list can remove its card while it scrolls.
        area.current!.setPointerCapture(press.pointer);
      }
      follow();
      if (!frame) {
        lastFrame = undefined;
        frame = requestAnimationFrame(scroll);
      }
    }

    function follow() {
      const target = findTarget(mouse.x, mouse.y);
      if (target !== over) {
        over?.removeAttribute("data-over");
        target?.setAttribute("data-over", "");
        over = target;
      }
      const { rect, x, y } = press!;
      const [left, top] = [rect.left + mouse.x - x, rect.top + mouse.y - y];
      ghost.current!.style.transform = `translate(${left}px, ${top}px)`;
    }

    /** Runs as long as the mouse stays at an edge where there is more to see. */
    function scroll(now: number) {
      // Nobody knows how long the first frame takes, and a slow one must not jump.
      const step = (SPEED * Math.min(now - (lastFrame ?? now - 8), 50)) / 1000;
      lastFrame = now;
      const outer = area.current!;
      const { left, right } = outer.getBoundingClientRect();
      const x = scrollStep(mouse.x, left, right, step);
      const vertical = (inner && over?.querySelector(inner)) || outer;
      const { top, bottom } = vertical.getBoundingClientRect();
      const y = scrollStep(mouse.y, top, bottom, step);

      const before = [outer.scrollLeft, vertical.scrollTop];
      if (x) outer.scrollLeft += x;
      if (y) vertical.scrollTop += y;
      const hasScrolled = outer.scrollLeft !== before[0] || vertical.scrollTop !== before[1];
      if (hasScrolled) follow();
      frame = hasScrolled ? requestAnimationFrame(scroll) : 0;
    }

    function end(target?: Element | null) {
      const wasDragging = isDragging;
      cancelAnimationFrame(frame);
      frame = 0;
      over?.removeAttribute("data-over");
      over = null;
      press = undefined;
      isDragging = false;
      if (wasDragging) onEnd(target ?? undefined);
    }
    const cancel = () => end();

    function onUp() {
      end(over);
      if (ignoresClick) clickTimer = window.setTimeout(() => (ignoresClick = false));
    }

    function onClick(event: MouseEvent) {
      if (!ignoresClick) return;
      event.preventDefault();
      event.stopPropagation();
    }

    /** A right-click ends the drag. While something is in the air, it opens no menu. */
    function onContextMenu(event: MouseEvent) {
      if (isDragging) {
        event.preventDefault();
        event.stopPropagation();
      }
      cancel();
    }

    function onKeyDown(event: KeyboardEvent) {
      if (!isDragging) return;
      event.preventDefault();
      event.stopPropagation();
      if (isActionKey(event, "close")) cancel();
    }

    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("click", onClick, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      clearTimeout(clickTimer);
      cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [area, ghost, handle, inner]);
}

/** How far to scroll at this position between two edges. Faster when closer to one of them. */
function scrollStep(position: number, start: number, end: number, step: number) {
  const nearStart = 1 - (position - start) / EDGE;
  const nearEnd = 1 - (end - position) / EDGE;
  if (nearStart <= 0 && nearEnd <= 0) return 0;
  // Browsers drop fractions of a pixel.
  return nearStart > nearEnd
    ? -Math.ceil(step * Math.min(nearStart, 1))
    : Math.ceil(step * Math.min(nearEnd, 1));
}

/** The space between two things that is closest to the mouse. */
export function closestGap(area: Element, x: number, y: number) {
  let closest: Element | null = null;
  let shortest = Infinity;
  for (const gap of area.querySelectorAll("[data-gap]")) {
    const { left, right, top, bottom } = gap.getBoundingClientRect();
    // A dashboard hides one of them in a small window.
    if (left === right) continue;
    // First the column, then the height.
    const distance = Math.max(left - x, x - right, 0) * 1e4 + Math.abs(y - (top + bottom) / 2);
    if (distance < shortest) [closest, shortest] = [gap, distance];
  }
  return closest;
}
