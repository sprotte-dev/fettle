import { useEffectEvent, useLayoutEffect, useRef } from "react";

interface Props {
  share: number;
  onResize: (share: number) => void;
}

/** Between the two halves. Dragging it changes their width, a double-click makes them equal. */
export function SplitEdge({ share, onResize }: Props) {
  const isDragging = useRef(false);
  const edge = useRef<HTMLDivElement>(null);
  /** Contains both halves. */
  const area = () => edge.current!.parentElement!;

  // Without rendering, the lists on both sides follow at once.
  const resize = (share: number) => area().style.setProperty("--share", String(share));
  // The edge of another tab can have left its own there.
  const start = useEffectEvent(() => resize(share));
  useLayoutEffect(() => start(), []);
  function finish(share: number) {
    // React writes nothing when it has the same number already.
    resize(share);
    onResize(share);
  }

  function end() {
    if (!isDragging.current) return;
    isDragging.current = false;
    // The mouse can be beyond the limits.
    const { width } = area().getBoundingClientRect();
    finish(area().firstElementChild!.getBoundingClientRect().width / width);
  }

  return (
    <div
      ref={edge}
      className="split-edge"
      // Leaves the focus where it is.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        // With Ctrl, it is a right-click on the Mac.
        if (event.button !== 0 || event.ctrlKey) return;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        isDragging.current = true;
        const { left, width } = area().getBoundingClientRect();
        resize((event.clientX - left) / width);
      }}
      onLostPointerCapture={end}
      onDoubleClick={() => finish(0.5)}
    />
  );
}
