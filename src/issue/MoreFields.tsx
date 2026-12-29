import type { Content, Field, FieldValue, FilledField, TimeTracking } from "../backend";
import { useActions } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { fullDate, longDay } from "../shared/dates";
import { ExternalLink, RichText } from "../shared/RichText";
import { tip } from "../shared/Tooltip";
import { Fact } from "./Fact";

/** Rows for the fields that Fettle only knows by their type. */
export function FieldRows({ fields }: { fields: (Field | FilledField)[] }) {
  return fields.map((field) => (
    <Fact key={field.id} name={field.name}>
      {"value" in field ? (
        <Value value={field.value} type={field.type} />
      ) : (
        <span className="muted">None</span>
      )}
    </Fact>
  ));
}

/** Fields that need the whole width, each with a title of its own. */
export function LongFields({ fields }: { fields: FilledField[] }) {
  return fields.map(
    ({ id, name, value }) =>
      value.kind === "longText" && (
        <section key={id} className="content-section" aria-label={name}>
          <h2>{name}</h2>
          <Value value={value} type="longText" />
        </section>
      ),
  );
}

/**
 * Splits the fields into those that matter for the issue and all others, which are empty or not in
 * use: Jira fills some fields with a default value in projects that do not even have them. Its own
 * page leaves these out. They are missing in the form of the issue, but so is everything that this
 * user must not change. Only fields that a team has added have default values.
 */
export function sortFields(content: Content | null | undefined) {
  const { form } = content ?? {};
  const fields = content?.fields ?? [];
  const isUsed = ({ id, type }: Field) =>
    !form?.canEdit ||
    !id.startsWith("customfield_") ||
    ["person", "people", "other"].includes(type) ||
    form.fields.some((field) => field.id === id);
  const isEmpty = ({ id }: Field) => !fields.some((field) => field.id === id);
  return {
    used: fields.filter(isUsed),
    others: [...fields.filter((field) => !isUsed(field)), ...(form?.fields.filter(isEmpty) ?? [])],
  };
}

function Value({ value, type }: { value: FieldValue; type: Field["type"] }) {
  const actions = useActions();
  switch (value.kind) {
    case "text":
      return <span className="plain-text">{value.content}</span>;
    case "url":
      return <ExternalLink url={value.content}>{value.content}</ExternalLink>;
    case "number":
      return value.content;
    case "date":
      return longDay(value.content);
    case "time":
      return fullDate(value.content);
    case "people":
      return (
        <span className="values">
          {value.content.map((person, index) => (
            <PersonName key={person.id || index} person={person} />
          ))}
        </span>
      );
    case "choices": {
      const names = value.content.map(({ name }) => name);
      if (type === "cascade") return names.join(" › ");
      if (names.length === 1 && type !== "labels") return names[0];
      return (
        <span className="values">
          {names.map((name, index) => (
            <span key={index} className="label">
              {name}
            </span>
          ))}
        </span>
      );
    }
    case "timeTracking":
      return timeText(value.content);
    case "longText":
      return (
        <div className="rich-text">
          <RichText node={value.content} />
        </div>
      );
    case "unreadable":
      return (
        <button
          type="button"
          {...tip("Open in Jira", "openInJira")}
          onClick={() => actions.run("openInJira")}
        >
          <span className="muted">Only shown in Jira</span>
        </button>
      );
  }
}

function timeText({ estimate, remaining, spent }: TimeTracking) {
  const parts = [
    estimate && `${estimate} estimated`,
    spent && `${spent} spent`,
    remaining && `${remaining} left`,
  ];
  return parts.filter(Boolean).join(", ");
}
