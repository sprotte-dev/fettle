import type { ReactNode } from "react";
import type { Issue } from "../backend";
import { isLoaded, useActions, type Field } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { fullDate, longDay } from "../shared/dates";
import { EditIcon } from "../shared/icons";
import { StatusIcon } from "../shared/StatusIcon";
import { tip } from "../shared/Tooltip";

/** Everything about the issue that is not a text. A click on a value changes it. */
export function Fields({ issue }: { issue: Issue }) {
  const { status, priority, assignee, labels, due, parent, kind, project, reporter } = issue;
  return (
    <dl>
      <FieldRow name="Status" field="status" issue={issue}>
        <StatusIcon category={status.category} /> {status.name}
      </FieldRow>
      <FieldRow name="Priority" field="priority" issue={issue}>
        {priority?.name ?? "None"}
      </FieldRow>
      <FieldRow name="Assignee" field="assignee" issue={issue}>
        <PersonName person={assignee} none="Unassigned" />
      </FieldRow>
      <FieldRow name="Labels" field="labels" issue={issue}>
        {labels.length === 0
          ? "None"
          : labels.map((label) => (
              <span key={label} className="label">
                {label}
              </span>
            ))}
      </FieldRow>
      <FieldRow name="Due date" field="due" issue={issue}>
        {due ? longDay(due) : "None"}
      </FieldRow>
      {parent ? (
        <Parent issue={issue} />
      ) : (
        <FieldRow name="Parent" field="parent" issue={issue}>
          None
        </FieldRow>
      )}
      {kind && <Fact name="Type">{kind.name}</Fact>}
      {project && <Fact name="Project">{project.name}</Fact>}
      {issue.isComplete && (
        <Fact name="Reporter">
          <PersonName person={reporter} none="None" />
        </Fact>
      )}
      {issue.created && <Fact name="Created">{fullDate(issue.created)}</Fact>}
      <Fact name="Updated">{fullDate(issue.updated)}</Fact>
    </dl>
  );
}

interface FieldProps {
  field: Field;
  name: string;
  issue: Issue;
  children: ReactNode;
}

/** Left out while Fettle does not know the value, which would look like an empty one. */
function FieldRow({ field, name, issue, children }: FieldProps) {
  const actions = useActions();
  if (!isLoaded(issue, field)) return null;
  return (
    <Fact name={name}>
      <button
        type="button"
        data-field={field}
        {...tip(`Change ${name.toLowerCase()}`, field)}
        onClick={(event) => actions.run(field, issue, event.currentTarget)}
      >
        {children}
      </button>
    </Fact>
  );
}

/** A click opens the parent, so changing it has a button of its own. */
function Parent({ issue }: { issue: Issue }) {
  const actions = useActions();
  const { key, summary } = issue.parent!;
  return (
    <Fact name="Parent">
      <div className="parent" data-field="parent">
        <button
          type="button"
          {...tip("Open parent", "openParent")}
          onClick={() => actions.run("openParent")}
        >
          <span className="muted">{key}</span> <span>{summary}</span>
        </button>
        <button
          type="button"
          aria-label="Change parent"
          {...tip("Change parent", "parent")}
          onClick={() => actions.run("parent", issue)}
        >
          <EditIcon />
        </button>
      </div>
    </Fact>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </>
  );
}
