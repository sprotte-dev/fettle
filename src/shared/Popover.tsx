import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

/** What something opens next to: an element, or where the mouse was. */
export type Anchor = Element | { x: number; y: number };

/** Whether something lies on top of the page. */
export const isDialogOpen = () => document.querySelector("dialog[open]") !== null;

const GAP = 4;
const MARGIN = 8;

export interface Size {
  width: number;
  height: number;
}

/** Styles that put something of at most this size next to the anchor and keep it in the window. */
export function nextTo(anchor: Anchor, { width, height }: Size): CSSProperties {
  const rect =
    anchor instanceof Element
      ? anchor.getBoundingClientRect()
      : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  const { left, right } = rect;
  // The anchor can be scrolled out of sight.
  const [top, bottom] = [rect.top, rect.bottom].map((y) =>
    Math.min(Math.max(y, MARGIN), innerHeight - MARGIN),
  );
  const above = top - GAP - MARGIN;
  const below = innerHeight - bottom - GAP - MARGIN;
  const horizontal =
    left + width + MARGIN <= innerWidth
      ? { left: Math.max(left, MARGIN) }
      : { right: Math.max(innerWidth - right, MARGIN) };
  const vertical =
    below >= height || below >= above
      ? { top: bottom + GAP, maxHeight: Math.min(below, height) }
      : { bottom: innerHeight - top + GAP, maxHeight: Math.min(above, height) };
  return { ...horizontal, ...vertical };
}

/** Like `nextTo`, but to the right or left. Without enough space on either side, it is the same. */
export function beside(anchor: Element, size: Size): CSSProperties {
  const { left, right, top } = anchor.getBoundingClientRect();
  const space = size.width + GAP + MARGIN;
  const isRight = right + space <= innerWidth;
  if (!isRight && left < space) return nextTo(anchor, size);
  return {
    ...(isRight ? { left: right + GAP } : { right: innerWidth - left + GAP }),
    top: Math.max(MARGIN, Math.min(top, innerHeight - size.height - MARGIN)),
    maxHeight: size.height,
  };
}

interface Props {
  label: string;
  className: string;
  /** Without one, it opens in the middle of the window. */
  anchor?: Anchor;
  /** The largest one it can have next to the anchor. Not needed without one. */
  size?: Size;
  onKeyDown?: (event: KeyboardEvent) => void;
  /** Clicking away does not close it, because something typed would be lost. */
  isForm?: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** Lies on top of everything else until the user chooses something, presses Esc or clicks away. */
export function Popover(props: Props) {
  const { label, className, anchor, size, onKeyDown, isForm, onClose, children } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  /** Selecting text can end outside, which must not close it. */
  const isPressedOutside = useRef(false);
  const [style] = useState(() => anchor && size && { ...nextTo(anchor, size), width: size.width });

  // Closing the dialog gives the focus back to where it was.
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={anchor ? `popover anchored ${className}` : `popover ${className}`}
      style={style}
      aria-label={label}
      onCancel={(event) => {
        // React also tells the dialog that this one was opened from.
        event.stopPropagation();
        // The owner removes it. Closing it here as well would leave an invisible dialog behind.
        event.preventDefault();
        onClose();
      }}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        isPressedOutside.current = event.target === dialog.current;
      }}
      onClick={(event) => {
        if (event.target === dialog.current && isPressedOutside.current && !isForm) onClose();
      }}
      onContextMenu={(event) => {
        // The menu of the system can paste a token.
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
          return;
        event.preventDefault();
        if (event.target === dialog.current && !isForm) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
