import { useEffect, useEffectEvent, type RefObject } from "react";
import { isActionKey } from "../shared/actions";

/** A click can move the mouse a little. */
const THRESHOLD = 4;
/** This close to an edge, the board scrolls. */
const EDGE = 48;
/** Pixels per second right at the edge. */
const SPEED = 1200;

interface Options {
  board: RefObject<HTMLElement | null>;
  /** What follows the mouse. It has to exist after `onStart`. */
  ghost: RefObject<HTMLElement | null>;
  /** Returns whether the card can be dragged. */
  onStart: (issueId: string, card: DOMRect) => boolean;
  /** Without a column when the user has cancelled or dropped the card elsewhere. */
  onEnd: (column?: number) => void;
}

/**
 * Lets the user drag the cards of a board. Uses pointer events, because Tauri intercepts HTML5 drag
 * and drop. The mouse moves the ghost and marks the column below it with `data-over` without
 * rendering anything in React.
 */
export function useDrag({ board, ghost, ...options }: Options) {
  const onStart = useEffectEvent(options.onStart);
  const onEnd = useEffectEvent(options.onEnd);

  useEffect(() => {
    let press: { id: string; pointer: number; x: number; y: number; card: DOMRect } | undefined;
    let isDragging = false;
    /** The release of the mouse button also ends in a click, which must not open anything. */
    let ignoresClick = false;
    let mouse = { x: 0, y: 0 };
    let over: Element | null = null;
    let frame = 0;
    let lastFrame: number | undefined;

    function onDown(event: PointerEvent) {
      ignoresClick = false;
      // With Ctrl, it is a right-click on the Mac.
      if (event.button !== 0 || event.ctrlKey || !(event.target instanceof Element)) return;
      const card = event.target.closest("[data-issue]");
      if (!card || !board.current?.contains(card)) return;
      press = {
        id: card.getAttribute("data-issue")!,
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        card: card.getBoundingClientRect(),
      };
    }

    function onMove(event: PointerEvent) {
      if (!press) return;
      // Another button can keep the browser from reporting the release.
      if (!(event.buttons & 1)) return cancel();
      mouse = { x: event.clientX, y: event.clientY };
      if (!isDragging) {
        if (Math.hypot(mouse.x - press.x, mouse.y - press.y) < THRESHOLD) return;
        if (!onStart(press.id, press.card)) {
          press = undefined;
          return;
        }
        isDragging = ignoresClick = true;
        // The mouse can leave the window, and the list can remove the card while it scrolls.
        board.current!.setPointerCapture(press.pointer);
      }
      follow();
      if (!frame) {
        lastFrame = undefined;
        frame = requestAnimationFrame(scroll);
      }
    }

    function follow() {
      const column = document.elementFromPoint(mouse.x, mouse.y)?.closest("[data-column]") ?? null;
      if (column !== over) {
        over?.removeAttribute("data-over");
        column?.setAttribute("data-over", "");
        over = column;
      }
      const { card, x, y } = press!;
      const [left, top] = [card.left + mouse.x - x, card.top + mouse.y - y];
      ghost.current!.style.transform = `translate(${left}px, ${top}px)`;
    }

    /** Runs as long as the mouse stays at an edge where there is more to see. */
    function scroll(now: number) {
      // Nobody knows how long the first frame takes, and a slow one must not jump.
      const step = (SPEED * Math.min(now - (lastFrame ?? now - 8), 50)) / 1000;
      lastFrame = now;
      const area = board.current!;
      const { left, right } = area.getBoundingClientRect();
      const x = scrollStep(mouse.x, left, right, step);
      const cards = over?.querySelector(".cards");
      const rect = cards?.getBoundingClientRect();
      const y = rect ? scrollStep(mouse.y, rect.top, rect.bottom, step) : 0;

      const before = [area.scrollLeft, cards?.scrollTop];
      if (x) area.scrollLeft += x;
      if (y) cards!.scrollTop += y;
      const hasScrolled = area.scrollLeft !== before[0] || cards?.scrollTop !== before[1];
      if (hasScrolled) follow();
      frame = hasScrolled ? requestAnimationFrame(scroll) : 0;
    }

    function end(column?: Element | null) {
      const wasDragging = isDragging;
      cancelAnimationFrame(frame);
      frame = 0;
      over?.removeAttribute("data-over");
      over = null;
      press = undefined;
      isDragging = false;
      if (wasDragging) onEnd(column ? Number(column.getAttribute("data-column")) : undefined);
    }
    const cancel = () => end();

    function onUp() {
      end(over);
      setTimeout(() => (ignoresClick = false));
    }

    function onClick(event: MouseEvent) {
      if (!ignoresClick) return;
      event.preventDefault();
      event.stopPropagation();
    }

    /** A right-click ends the drag. While a card is in the air, it opens no menu. */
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
  }, [board, ghost]);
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
