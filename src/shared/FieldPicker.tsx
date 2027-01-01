import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import type { Issue } from "../backend";
import { useActions, type Pickable } from "./actions";
import {
  DuePicker,
  LabelsPicker,
  ParentPicker,
  PersonPicker,
  PriorityPicker,
  type PickerProps,
} from "./pickers";
import { StatusPicker } from "./statusPickers";
import type { Anchor } from "./Popover";
import { AnyFieldPicker, ListValuePicker, ValuePicker } from "./valuePickers";

export interface Picked {
  /** "any" asks for the field first. */
  field: Pickable;
  issue: Issue;
  anchor?: Anchor;
  /** Whether it is for the selected issue of the list, and so only as long as that is in sight. */
  isTicked?: boolean;
}

/** Changes a field of an issue, whatever it can contain. */
export function FieldPicker({ field, isTicked = false, ...props }: PickerProps & Picked) {
  const { issue, onClose } = props;
  const { subscribe, current, shell } = useActions();
  const isActive = useSyncExternalStore(
    subscribe,
    () => current().view?.ticked?.issues.some(({ id }) => id === issue.id) ?? false,
  );
  const close = useEffectEvent(() => {
    onClose();
    shell.tell(
      Promise.reject(`Nothing has changed: the list does not show ${issue.key} any more.`),
    );
  });
  const isGone = isTicked && !isActive;
  useEffect(() => {
    if (isGone) close();
  }, [isGone]);

  if (typeof field === "object" && "isChosen" in field) {
    return <ListValuePicker field={field} {...props} />;
  }
  if (typeof field === "object") return <ValuePicker field={field} {...props} />;
  switch (field) {
    case "status":
      return <StatusPicker {...props} />;
    case "assignee":
      return <PersonPicker {...props} />;
    case "priority":
      return <PriorityPicker {...props} />;
    case "labels":
      return <LabelsPicker {...props} />;
    case "due":
      return <DuePicker {...props} />;
    case "parent":
      return <ParentPicker {...props} />;
    case "any":
      return <AnyFieldPicker {...props} />;
  }
}
