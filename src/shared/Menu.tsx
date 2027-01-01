import { Fragment, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import type { Issue } from "../backend";
import { ACTIONS, ACTION_IDS, actionKey, useActions } from "./actions";
import { isRealMove } from "./hover";
import { Popover, type Anchor } from "./Popover";
import { issuesText } from "./text";
import "./Menu.css";

const SIZE = { width: 200, height: 340 };

interface Props {
  anchor: Anchor;
  onClose: () => void;
}

export interface Item {
  name: string;
  key?: string;
  run: () => void;
  /** What it is about, if that is not the same for all. Shown above the first one. */
  section?: string;
}

/**
 * The right-click menu of an issue, with every action that is allowed for it. A selected issue has
 * those first that are for the whole selection.
 */
export function Menu({ issue, ...props }: Props & { issue: Issue }) {
  // Pickers open next to the field instead of where the menu was.
  const context = useActions().context(issue, undefined, true);
  const { several } = context;
  const items = ACTION_IDS.flatMap((id) => {
    const { name, isInMenu, scope, prepare } = ACTIONS[id];
    const run = isInMenu && prepare?.(context);
    if (!run) return [];
    const section = several && (scope === "all" ? issuesText(several.issues.length) : issue.key);
    return [{ name, key: actionKey(ACTIONS[id]), run, section }];
  });
  if (several) items.sort((a, b) => rank(a, issue) - rank(b, issue));
  return <MenuItems name={issue.key} items={items} {...props} />;
}

const rank = ({ section }: Item, issue: Issue) => Number(section === issue.key);

/** The right-click menu of anything else. */
export function MenuItems({
  name,
  items,
  anchor,
  onClose,
}: Props & { name: string; items: Item[] }) {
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
        {items.map(({ name, key, run, section }, index) => (
          <Fragment key={name}>
            {section !== items[index - 1]?.section && <h3>{section}</h3>}
            <button
              role="menuitem"
              onClick={() => {
                // The action may move the focus, which needs the menu to be gone.
                flushSync(onClose);
                run();
              }}
            >
              {name} {key && <kbd>{key}</kbd>}
            </button>
          </Fragment>
        ))}
      </div>
    </Popover>
  );
}
