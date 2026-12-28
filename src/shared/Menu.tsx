import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import type { Issue } from "../backend";
import { ACTIONS, ACTION_IDS, actionKey, useActions } from "./actions";
import { isRealMove } from "./hover";
import { Popover, type Anchor } from "./Popover";
import "./Menu.css";

const SIZE = { width: 200, height: 310 };

interface Props {
  issue: Issue;
  anchor: Anchor;
  onClose: () => void;
}

/** The right-click menu of an issue, with every action that is allowed for it. */
export function Menu({ issue, anchor, onClose }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const actions = useActions();
  // Pickers open next to the field instead of where the menu was.
  const context = actions.context(issue);
  const items = ACTION_IDS.map((id) => ACTIONS[id])
    .filter(({ isInMenu }) => isInMenu)
    .map((action) => ({ action, run: action.prepare?.(context) }));

  function onKeyDown(event: KeyboardEvent) {
    const buttons = [...list.current!.querySelectorAll("button")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const targets: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: buttons.length - 1,
      Tab: event.shiftKey ? index - 1 : index + 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    buttons[(target + buttons.length) % buttons.length].focus();
  }

  function onPointerMove(event: PointerEvent) {
    if (!isRealMove(event.nativeEvent) || !(event.target instanceof Element)) return;
    event.target.closest("button")?.focus();
  }

  return (
    <Popover
      label={`Actions for ${issue.key}`}
      className="menu"
      anchor={anchor}
      size={SIZE}
      onKeyDown={onKeyDown}
      onClose={onClose}
    >
      <div ref={list} role="menu" aria-label={issue.key} onPointerMove={onPointerMove}>
        {items.map(
          ({ action, run }) =>
            run && (
              <button
                key={action.name}
                role="menuitem"
                onClick={() => {
                  // The action may move the focus, which needs the menu to be gone.
                  flushSync(onClose);
                  run();
                }}
              >
                {action.name} <kbd>{actionKey(action)}</kbd>
              </button>
            ),
        )}
      </div>
    </Popover>
  );
}
