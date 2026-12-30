import { useState, type ReactNode } from "react";
import type { Content, Issue } from "../backend";
import { isLoaded, useActions, type Field } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { fullDate, longDay } from "../shared/dates";
import { EditIcon } from "../shared/icons";
import { isForTab } from "../shared/keys";
import { valueIn } from "../shared/listFields";
import { StatusIcon } from "../shared/StatusIcon";
import { tip } from "../shared/Tooltip";
import { Fact } from "./Fact";
import { FieldRows, sortFields, tabOf, type ShownTab } from "./MoreFields";

interface Props {
  issue: Issue;
  content: Content | null | undefined;
  /** Their fields are next to the description instead. */
  tabs: ShownTab[];
}

/** Everything about the issue that is not a text. A click on a value changes it. */
export function Fields({ issue, content, tabs }: Props) {
  const { status, priority, assignee, labels, due, parent, kind, project } = issue;
  // Stays when the user moves on to the next issue.
  const [showsAll, setShowsAll] = useState(false);
  const isHere = ({ id }: { id: string }) => !tabOf(tabs, id);
  const fields = sortFields(content);
  const used = fields.used.filter(isHere);
  const others = fields.others.filter(isHere);
  return (
    <>
      <dl>
        <FieldRow name="Status" field="status" issue={issue}>
          <StatusIcon status={status} /> {status.name}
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
        <FieldRows
          issue={issue}
          fields={used.filter(({ value }) => value.kind !== "longText")}
          form={content?.form}
        />
        {kind && <Fact name="Type">{kind.name}</Fact>}
        {project && <Fact name="Project">{project.name}</Fact>}
        {issue.isComplete && (
          <FieldRows issue={issue} fields={[reporterOf(issue)]} form={content?.form} />
        )}
        {issue.created && <Fact name="Created">{fullDate(issue.created)}</Fact>}
        <Fact name="Updated">{fullDate(issue.updated)}</Fact>
        {showsAll && <FieldRows issue={issue} fields={others} form={content?.form} />}
      </dl>
      {others.length > 0 && (
        <p className="more-fields">
          <button type="button" aria-expanded={showsAll} onClick={() => setShowsAll(!showsAll)}>
            {showsAll
              ? "Show fewer fields"
              : `Show ${others.length} more ${others.length === 1 ? "field" : "fields"}`}
          </button>
        </p>
      )}
    </>
  );
}

/** Jira's form says whether the user may change it, like for the fields that a team has added. */
const reporterOf = (issue: Issue) => ({
  id: "reporter",
  name: "Reporter",
  type: "person" as const,
  value: valueIn(issue, "reporter") ?? undefined,
});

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
      <div className="with-edit" data-field="parent">
        <button
          type="button"
          {...tip("Open parent", "openParent")}
          onClick={(event) => actions.parts.panel?.openParent?.(isForTab(event))}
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
