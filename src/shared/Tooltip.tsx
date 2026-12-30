import type { ComponentProps } from "react";
import { ACTIONS, actionKey, useActions, type ActionId } from "./actions";
import { useHover } from "./hover";
import { nextTo } from "./Popover";
import "./Tooltip.css";

const DELAY = 500;
const WIDTH = 280;
/** About how much space it needs. The value of a field can be long. */
const heightOf = (text = "") => Math.max(60, Math.ceil(text.length / 30) * 20);

/** Gives an element a tooltip, with the key of the action that a click on it runs. */
export const tip = (text: string, action?: ActionId) => ({
  "data-tip": text,
  "data-tip-key": action && actionKey(ACTIONS[action]),
});

/** Puts it above an open dialog as well. */
export const raise = (element: HTMLElement | null) => element?.showPopover();

/** Shows the tooltip of whatever the mouse rests on. The window needs it only once. */
export function Tooltip() {
  const element = useHover("[data-tip]", DELAY);
  if (!(element instanceof HTMLElement || element instanceof SVGElement)) return null;
  const { tip, tipKey } = element.dataset;
  return (
    <div
      ref={raise}
      popover="manual"
      className="tooltip"
      role="tooltip"
      style={{
        ...nextTo(element, { width: WIDTH, height: heightOf(tip) }),
        // Nobody can scroll in it.
        maxHeight: "none",
      }}
    >
      {tip} {tipKey && <kbd>{tipKey}</kbd>}
    </div>
  );
}

interface ActionButtonProps extends Pick<
  ComponentProps<"button">,
  "aria-pressed" | "children" | "disabled"
> {
  action: ActionId;
}

/** A button with only an icon. Its name and key come from the action. */
export function ActionButton({ action, ...props }: ActionButtonProps) {
  const actions = useActions();
  const { name } = ACTIONS[action];
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={name}
      {...tip(name, action)}
      onClick={() => actions.run(action)}
      {...props}
    />
  );
}
