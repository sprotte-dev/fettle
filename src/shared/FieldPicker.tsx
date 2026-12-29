import type { Issue } from "../backend";
import type { Pickable } from "./actions";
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
}

/** Changes a field of an issue, whatever it can contain. */
export function FieldPicker({ field, ...props }: PickerProps & Picked) {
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
