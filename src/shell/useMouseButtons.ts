import { useEffect, useEffectEvent } from "react";
import { ACTIONS, type ActionId, type Actions } from "../shared/actions";
import { isDialogOpen } from "../shared/Popover";

/** The buttons at the side of a mouse. */
const SIDE_BUTTONS: Partial<Record<number, ActionId>> = { 3: "back", 4: "forward" };

/** They do nothing while the left button holds or selects something. */
export const isSideClick = ({ button, buttons }: Pick<MouseEvent, "button" | "buttons">) =>
  button in SIDE_BUTTONS && !(buttons & 1);

/** Goes back and forward with the buttons at the side of the mouse. */
export function useMouseButtons(actions: Actions) {
  const onMouseUp = useEffectEvent((event: MouseEvent) => {
    const id = SIDE_BUTTONS[event.button];
    if (!id) return;
    // The web view would go through its own history.
    event.preventDefault();
    if (!isSideClick(event) || isDialogOpen()) return;
    ACTIONS[id].prepare?.(actions.context())?.();
  });

  useEffect(() => {
    const listen = (event: MouseEvent) => onMouseUp(event);
    window.addEventListener("mouseup", listen);
    return () => window.removeEventListener("mouseup", listen);
  }, []);
}
