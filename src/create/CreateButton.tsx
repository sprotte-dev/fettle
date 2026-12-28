import { use, useSyncExternalStore } from "react";
import { PlusIcon } from "../shared/icons";
import { ActionButton } from "../shared/Tooltip";
import { hasContent, NewIssueContext } from "./newIssue";
import "./Create.css";

/** A dot reminds the user of an unfinished new issue. */
export function CreateButton() {
  const newIssue = use(NewIssueContext);
  const { draft } = useSyncExternalStore(newIssue.subscribe, newIssue.read);
  return (
    <ActionButton action="create">
      <PlusIcon />
      {hasContent(draft) && <span className="unfinished" role="img" aria-label="Unfinished" />}
    </ActionButton>
  );
}
