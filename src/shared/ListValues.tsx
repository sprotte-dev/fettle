import type { Issue, ListField } from "../backend";
import { Avatar } from "./Avatar";
import { valueText } from "./fieldText";
import { shortText, useListFields, valueIn } from "./listFields";
import { tip } from "./Tooltip";
import "./ListValues.css";

/** How the window calls the fields that have a picker of their own. */
const OWN: Record<string, string | undefined> = {
  duedate: "due",
  parent: "parent",
  // Jira decides who may change it, which Fettle does not know.
  reporter: undefined,
};

/** What the chosen fields contain, for a row or card. A click changes them, see `data-field`. */
export function ListValues({ issue }: { issue: Issue }) {
  return useListFields().map((field) => <Value key={field.id} issue={issue} field={field} />);
}

function Value({ issue, field }: { issue: Issue; field: ListField }) {
  const value = valueIn(issue, field.id);
  if (!value) return null;
  return (
    <span
      className="list-value"
      data-field={field.id in OWN ? OWN[field.id] : field.id}
      {...tip(`${field.name}: ${valueText(value, field.type)}`)}
    >
      {value.kind === "people" ? (
        <span role="img" aria-label={valueText(value, field.type)}>
          {value.content.map((person) => (
            <Avatar key={person.id} person={person} />
          ))}
        </span>
      ) : (
        shortText(value, field)
      )}
    </span>
  );
}
