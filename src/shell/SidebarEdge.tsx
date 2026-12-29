import { useRef, type RefObject } from "react";

/** Belongs to this Mac, not to an account. */
const KEY = "sidebarWidth";

/** Missing until the user has chosen one. `Sidebar.css` has the default and the limits. */
export const savedWidth = () => Number(localStorage.getItem(KEY)) || undefined;

interface Props {
  sidebar: RefObject<HTMLElement | null>;
  onResize: (width: number | undefined) => void;
}

/** The right edge of the sidebar. Dragging it changes the width, a double-click resets it. */
export function SidebarEdge({ sidebar, onResize }: Props) {
  /** `grip` is the distance from the mouse to the edge. */
  const drag = useRef<{ grip: number; hasMoved: boolean }>(undefined);

  function end() {
    if (drag.current?.hasMoved) {
      // The mouse can be beyond the limits.
      const width = sidebar.current!.offsetWidth;
      localStorage.setItem(KEY, String(width));
      onResize(width);
    }
    drag.current = undefined;
  }

  return (
    <div
      className="edge"
      // Leaves the focus where it is.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        // With Ctrl, it is a right-click on the Mac.
        if (event.button !== 0 || event.ctrlKey) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { grip: sidebar.current!.offsetWidth - event.clientX, hasMoved: false };
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        drag.current.hasMoved = true;
        onResize(event.clientX + drag.current.grip);
      }}
      onLostPointerCapture={end}
      onDoubleClick={() => {
        localStorage.removeItem(KEY);
        onResize(undefined);
      }}
    />
  );
}
