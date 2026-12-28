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
  // Pickers open next to the field instead of where the menu was.
  const context = useActions().context(issue);
  const items = ACTION_IDS.map((id) => ACTIONS[id])
    .filter(({ isInMenu }) => isInMenu)
    .flatMap((action) => {
      const run = action.prepare?.(context);
      return run ? [{ name: action.name, key: actionKey(action), run }] : [];
    });
  return <MenuItems name={issue.key} items={items} anchor={anchor} onClose={onClose} />;
}

interface ItemsProps {
  /** What the menu is about. */
  name: string;
  items: { name: string; key?: string; run: () => void }[];
  anchor: Anchor;
  onClose: () => void;
}

export function MenuItems({ name, items, anchor, onClose }: ItemsProps) {
  const list = useRef<HTMLDivElement>(null);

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
      label={`Actions for ${name}`}
      className="menu"
      anchor={anchor}
      size={SIZE}
      onKeyDown={onKeyDown}
      onClose={onClose}
    >
      <div ref={list} role="menu" aria-label={name} onPointerMove={onPointerMove}>
        {items.map(({ name, key, run }) => (
          <button
            key={name}
            role="menuitem"
            onClick={() => {
              // The action may move the focus, which needs the menu to be gone.
              flushSync(onClose);
              run();
            }}
          >
            {name} {key && <kbd>{key}</kbd>}
          </button>
        ))}
      </div>
    </Popover>
  );
}
