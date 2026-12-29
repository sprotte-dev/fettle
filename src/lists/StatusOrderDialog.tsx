import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import type { KnownStatus } from "../backend";
import { ACTIONS, actionKey, isActionKey } from "../shared/actions";
import { rowId } from "../shared/Palette";
import { Popover, type Anchor } from "../shared/Popover";
import { StatusIcon } from "../shared/StatusIcon";
import { closestGap, useDrag } from "../shared/useDrag";
import { moveStatus, statusKey, type StatusOrder } from "./statusOrder";
import "./StatusOrderDialog.css";

const SIZE = { width: 300, height: 480 };

interface Props {
  /** Without one, it opens in the middle of the window. */
  anchor?: Anchor;
  order: StatusOrder;
  /** Whether the user has chosen it. */
  isOwn: boolean;
  /** Why the order could not be read. */
  error: string | undefined;
  /** An empty order goes back to the default. */
  onChange: (order: KnownStatus[]) => void;
  onClose: () => void;
}

/** Lets the user put the statuses in order. Everything behind it follows at once. */
export function StatusOrderDialog({ anchor, order, isOwn, error, onChange, onClose }: Props) {
  const { shown } = order;
  const id = "status-order";
  // A sync can add and remove others meanwhile.
  const [selectedKey, setSelectedKey] = useState<string>();
  const [dragged, setDragged] = useState<{ status: KnownStatus; width: number }>();
  const list = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const indexOf = (key: string | undefined) =>
    shown.findIndex((status) => statusKey(status) === key);
  const index = Math.max(indexOf(selectedKey), 0);
  const selected = shown[index] as KnownStatus | undefined;
  const draggedKey = dragged && statusKey(dragged.status);

  useEffect(() => list.current?.focus(), []);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const select = (index: number) => setSelectedKey(statusKey(shown[index]));

  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= shown.length || from === to) return;
    select(from);
    onChange(moveStatus(order, from, to));
  }

  function onKeyDown(event: KeyboardEvent) {
    const last = shown.length - 1;
    if (isActionKey(event, "next")) select(Math.min(index + 1, last));
    else if (isActionKey(event, "previous")) select(Math.max(index - 1, 0));
    else if (isActionKey(event, "first")) select(0);
    else if (isActionKey(event, "last")) select(last);
    else if (isActionKey(event, "tileUp")) move(index, index - 1);
    else if (isActionKey(event, "tileDown")) move(index, index + 1);
    else if (event.key === "Enter") onClose();
    else return;
    event.preventDefault();
  }

  useDrag({
    area: list,
    ghost,
    handle: "[data-status]",
    findTarget: (x, y) => closestGap(list.current!, x, y),
    onStart(row) {
      // A sync can have removed it since the mouse button went down.
      if (!row.isConnected) return false;
      const index = Number(row.getAttribute("data-status"));
      flushSync(() => {
        select(index);
        setDragged({ status: shown[index], width: row.getBoundingClientRect().width });
      });
      return true;
    },
    onEnd(gap) {
      setDragged(undefined);
      if (!gap) return;
      const from = indexOf(draggedKey);
      const to = Number(gap.getAttribute("data-gap"));
      move(from, to > from ? to - 1 : to);
    },
  });

  const row = (status: KnownStatus) => (
    <>
      <StatusIcon status={status} />
      <span>{status.name}</span>
    </>
  );
  const gap = (index: number) => <div key={`gap ${index}`} className="gap" data-gap={index} />;
  return (
    <Popover
      label={ACTIONS.arrangeStatuses.name}
      className="status-order"
      anchor={anchor}
      size={SIZE}
      onClose={() => !dragged && onClose()}
    >
      <header>
        <h1>{ACTIONS.arrangeStatuses.name}</h1>
        <p className="muted">For every list and project board, only in Fettle.</p>
      </header>
      {error !== undefined ? (
        <p role="alert">{error}</p>
      ) : shown.length === 0 ? (
        <p className="muted">The statuses appear here after the first sync.</p>
      ) : (
        <div
          ref={list}
          className="choices"
          role="listbox"
          aria-label="Statuses"
          aria-activedescendant={selected && rowId(id, selected.ids[0])}
          tabIndex={0}
          data-dragging={dragged && ""}
          onKeyDown={onKeyDown}
        >
          {shown.flatMap((status, place) => [
            gap(place),
            <div
              key={statusKey(status)}
              id={rowId(id, status.ids[0])}
              className="choice"
              role="option"
              aria-selected={place === index}
              data-status={place}
              data-dragged={statusKey(status) === draggedKey || undefined}
              onClick={() => select(place)}
            >
              {row(status)}
            </div>,
          ])}
          {gap(shown.length)}
        </div>
      )}
      <footer className="muted">
        <span>
          Drag, or press <kbd>{actionKey(ACTIONS.tileUp)}</kbd> <kbd>{actionKey(ACTIONS.tileDown)}</kbd>
        </span>
        {isOwn && (
          <button
            type="button"
            onClick={() => {
              onChange([]);
              list.current?.focus();
            }}
          >
            Reset
          </button>
        )}
      </footer>
      {dragged && (
        <div ref={ghost} className="choice ghost" style={{ width: dragged.width }} aria-hidden>
          {row(dragged.status)}
        </div>
      )}
    </Popover>
  );
}
