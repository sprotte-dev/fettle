import { useState } from "react";
import type { Content, Issue } from "../backend";
import { isLoaded, useActions, type Field } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { fullDate, longDay } from "../shared/dates";
import { EditIcon } from "../shared/icons";
import { isForTab } from "../shared/keys";
import { valueIn } from "../shared/listFields";
import { REPORTER, useMainFields } from "../shared/mainFields";
import { StatusIcon } from "../shared/StatusIcon";
import { tip } from "../shared/Tooltip";
import { Fact, None, type FactProps } from "./Fact";
import { FieldButton } from "./FieldButton";
import { FieldLine } from "./FieldLine";
import { FieldRows, isLong, Labels, sortFields, tabOf, type ShownTab } from "./MoreFields";

interface Props {
  issue: Issue;
  content: Content | null | undefined;
  /** Their fields are next to the description instead. */
  tabs: ShownTab[];
}

/**
 * Everything about the issue that is not a text. A click on a value changes it. The styles decide
 * between the whole list and a line that the rest of the list only follows on request.
 */
export function Fields({ issue, content, tabs }: Props) {
  const { status, priority, assignee, labels, due, parent, kind, project } = issue;
  // Stays when the user moves on to the next issue.
  const [showsAll, setShowsAll] = useState(false);
  const reporter = valueIn(issue, "reporter") ?? undefined;
  const isHere = ({ id }: { id: string }) => !tabOf(tabs, id);
  const fields = sortFields(content);
  const used = fields.used.filter(isHere);
  const others = fields.others.filter(isHere);
  const { ids } = useMainFields();
  const has = (id: string) => ids.includes(id);
  return (
    <>
      <FieldLine
        issue={issue}
        content={content}
        ids={ids}
        showsAll={showsAll}
        onShowAll={setShowsAll}
      />
      <dl data-open={showsAll || undefined}>
        <FieldRow name="Status" field="status" issue={issue} isInLine={has("status")}>
          <StatusIcon status={status} /> {status.name}
        </FieldRow>
        <FieldRow name="Priority" field="priority" issue={issue} isInLine={has("priority")}>
          {priority?.name ?? <None />}
        </FieldRow>
        <FieldRow name="Assignee" field="assignee" issue={issue} isInLine={has("assignee")}>
          <PersonName person={assignee} none="Unassigned" />
        </FieldRow>
        <FieldRow
          name="Labels"
          field="labels"
          issue={issue}
          isInLine={has("labels")}
          isWide={isLong(labels.join(", "))}
        >
          {labels.length === 0 ? <None /> : <Labels names={labels} />}
        </FieldRow>
        <FieldRow name="Due date" field="due" issue={issue} isInLine={has("duedate")}>
          {due ? longDay(due) : <None />}
        </FieldRow>
        {parent ? (
          <Parent issue={issue} />
        ) : (
          <FieldRow name="Parent" field="parent" issue={issue}>
            <None />
          </FieldRow>
        )}
        <FieldRows
          issue={issue}
          fields={used.filter(({ value }) => value.kind !== "longText")}
          form={content?.form}
          inLine={ids}
        />
        {kind && (
          <Fact name="Type" isInLine={has("issuetype")} isWide={isLong(kind.name)}>
            {kind.name}
          </Fact>
        )}
        {project && (
          <Fact name="Project" isInLine={has("project")} isWide={isLong(project.name)}>
            {project.name}
          </Fact>
        )}
        {issue.isComplete && (
          <FieldRows
            issue={issue}
            fields={[{ ...REPORTER, value: reporter }]}
            form={content?.form}
            inLine={ids}
          />
        )}
        {issue.created && (
          <Fact name="Created" isInLine={has("created")}>
            {fullDate(issue.created)}
          </Fact>
        )}
        <Fact name="Updated" isInLine={has("updated")}>
          {fullDate(issue.updated)}
        </Fact>
        {showsAll && <FieldRows issue={issue} fields={others} form={content?.form} inLine={ids} />}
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

interface FieldProps extends FactProps {
  field: Field;
  issue: Issue;
}

/** Left out while Fettle does not know the value, which would look like an empty one. */
function FieldRow({ field, name, issue, children, ...layout }: FieldProps) {
  if (!isLoaded(issue, field)) return null;
  return (
    <Fact name={name} {...layout}>
      <FieldButton field={field} name={name} issue={issue}>
        {children}
      </FieldButton>
    </Fact>
  );
}

/** A click opens the parent, so changing it has a button of its own. */
function Parent({ issue }: { issue: Issue }) {
  const actions = useActions();
  const { key, summary } = issue.parent!;
  return (
    <Fact name="Parent" isWide>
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
