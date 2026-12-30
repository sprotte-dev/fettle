import type { ReactNode } from "react";
import type { Content, Issue } from "../backend";
import { isLoaded, useActions } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { fullDate, longDay } from "../shared/dates";
import { ChevronIcon } from "../shared/icons";
import { useListFields, valueIn } from "../shared/listFields";
import { REPORTER } from "../shared/mainFields";
import { StatusIcon } from "../shared/StatusIcon";
import { None } from "./Fact";
import { FieldButton } from "./FieldButton";
import { Labels, OtherValue, Short, type ShownField } from "./MoreFields";

interface Props {
  issue: Issue;
  content: Content | null | undefined;
  /** The IDs of the fields that the user wants to see here, see `useMainFields`. */
  ids: string[];
  showsAll: boolean;
  onShowAll: (showsAll: boolean) => void;
}

/**
 * The main fields, for a page that has no space for the list next to its texts. Empty ones are there
 * as well, so that each keeps its place and can be filled in. One that belongs to another tab is also
 * there, so that the tab stays complete.
 */
export function FieldLine({ issue, content, ids, showsAll, onShowAll }: Props) {
  const { shell } = useActions();
  const listFields = useListFields();
  return (
    <div className="field-line" role="group" aria-label="Main fields">
      {ids.map((id) => {
        const own = ownValue(issue, id);
        if (own !== undefined) return own && <div key={id}>{own}</div>;
        const field = otherField(issue, content, listFields, id);
        if (!field) return null;
        const title = <Title>{field.name}</Title>;
        return (
          <div key={id}>
            <OtherValue issue={issue} field={field} form={content?.form} title={title} />
          </div>
        );
      })}
      <button
        type="button"
        className="quiet"
        aria-expanded={showsAll}
        onClick={() => onShowAll(!showsAll)}
      >
        {showsAll ? "Fewer fields" : "All fields"} <ChevronIcon />
      </button>
      {showsAll && (
        <button
          type="button"
          className="quiet"
          onClick={(event) => shell.chooseMainFields(event.currentTarget)}
        >
          Choose main fields
        </button>
      )}
    </div>
  );
}

const Title = ({ children }: { children: ReactNode }) => (
  <span className="muted title">{children}</span>
);

/** `null` while Fettle does not know it, `undefined` for a field without a place of its own. */
function ownValue(issue: Issue, id: string): ReactNode {
  const { status, priority, assignee, due, labels, kind, project, created, updated } = issue;
  switch (id) {
    case "status":
      return (
        <FieldButton field="status" name="Status" issue={issue} label={`Status: ${status.name}`}>
          <StatusIcon status={status} /> <Short text={status.name} />
        </FieldButton>
      );
    case "priority":
      return isLoaded(issue, "priority") ? (
        <FieldButton field="priority" name="Priority" issue={issue}>
          <Title>Priority</Title> {priority ? <Short text={priority.name} /> : <None />}
        </FieldButton>
      ) : null;
    case "assignee":
      return (
        <FieldButton
          field="assignee"
          name="Assignee"
          issue={issue}
          label={assignee ? `Assignee: ${assignee.name}` : undefined}
        >
          <Short text={assignee?.name ?? ""}>
            <PersonName person={assignee} none="Unassigned" />
          </Short>
        </FieldButton>
      );
    case "duedate":
      return isLoaded(issue, "due") ? (
        <FieldButton field="due" name="Due date" issue={issue}>
          <Title>Due date</Title> {due ? longDay(due) : <None />}
        </FieldButton>
      ) : null;
    case "labels":
      return isLoaded(issue, "labels") ? (
        <FieldButton field="labels" name="Labels" issue={issue}>
          <Title>Labels</Title>{" "}
          {labels.length > 0 ? (
            <Short text={labels.join(", ")}>
              <Labels names={labels} />
            </Short>
          ) : (
            <None />
          )}
        </FieldButton>
      ) : null;
    case "issuetype":
      return kind && named("Type", kind.name);
    case "project":
      return project && named("Project", project.name);
    case "created":
      return created && named("Created", fullDate(created));
    case "updated":
      return named("Updated", fullDate(updated));
  }
}

const named = (name: string, value: string) => (
  <>
    <Title>{name}</Title> <Short text={value} />
  </>
);

/**
 * The lists know the latest value of their fields, also while the page of the issue is outdated or not
 * loaded. An empty field is only there when the issue has it: others belong to other projects.
 */
function otherField(
  issue: Issue,
  content: Content | null | undefined,
  listFields: ShownField[],
  id: string,
): ShownField | undefined {
  const latest = valueIn(issue, id);
  const { fields, form } = content ?? {};
  const inPage = fields ? [...fields, ...(form?.fields ?? [])] : [];
  const field =
    id === REPORTER.id
      ? latest !== undefined && REPORTER
      : (inPage.find((field) => field.id === id) ??
        (latest && listFields.find((field) => field.id === id)));
  if (!field) return undefined;
  return latest === undefined ? field : { ...field, value: latest ?? undefined };
}
