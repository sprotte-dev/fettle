import { use, type MouseEvent, type ReactNode, type RefObject } from "react";
import type {
  Choice,
  Content,
  Draft,
  Field,
  FieldValue,
  FilledField,
  Form,
  Issue,
  IssueDetails,
} from "../backend";
import type { EditorHandle, People } from "../editor/Editor";
import { ReleasesContext } from "../releases/release";
import { useActions } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { isEditable, valueText } from "../shared/fieldText";
import { EditIcon } from "../shared/icons";
import { isForTab } from "../shared/keys";
import { ExternalLink, RichText, type AdfNode } from "../shared/RichText";
import { tip } from "../shared/Tooltip";
import { isCurrent, LongText } from "./Description";
import { Fact, None } from "./Fact";

interface RowsProps {
  issue: Issue;
  fields: ShownField[];
  form: Form | null | undefined;
  /** The IDs of those that the line above the list has already. */
  inLine?: string[];
}

/** Rows for the reporter and the fields that Fettle only knows by their type. */
export function FieldRows({ issue, fields, form, inLine }: RowsProps) {
  return fields.map((field) => (
    <Fact
      key={field.id}
      name={field.name}
      isInLine={inLine?.includes(field.id)}
      isWide={field.value && needsRow(field.value, field.type)}
    >
      <OtherValue issue={issue} field={field} form={form} />
    </Fact>
  ));
}

/** Whether a text hardly fits where two fields are next to each other. */
export const isLong = (text: string) => text.length > 24;

function needsRow(value: FieldValue, type: Field["type"]) {
  if (["timeTracking", "url", "longText"].includes(value.kind)) return true;
  // Everyone has a picture as well.
  if (value.kind === "people" && value.content.length > 1) return true;
  return isLong(valueText(value, type));
}

export const Labels = ({ names }: { names: string[] }) =>
  names.map((name, index) => (
    <span key={index} className="label">
      {name}
    </span>
  ));

/** A value for a place that has only one row. If it does not fit, the tooltip has all of it. */
export const Short = ({ text, children }: { text: string; children?: ReactNode }) => (
  <span
    className="short"
    onPointerEnter={({ currentTarget }) => {
      // The name of a person is cut off on its own.
      const names = currentTarget.querySelectorAll(".person > :last-child");
      const parts = [currentTarget, ...names];
      const isCut = parts.some(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth);
      if (isCut) currentTarget.dataset.tip = text;
      else delete currentTarget.dataset.tip;
    }}
  >
    {children ?? text}
  </span>
);

interface OtherValueProps {
  issue: Issue;
  field: ShownField;
  form: Form | null | undefined;
  /** The name of the field, where it is not next to the value already. The value is short then. */
  title?: ReactNode;
}

/** The value of a field that Fettle only knows by its type. A click changes it. */
export function OtherValue({ issue, field, form, title }: OtherValueProps) {
  const actions = useActions();
  const releases = use(ReleasesContext);
  const { id, name, value } = field;
  const known = form?.fields.find((known) => known.id === id);
  const opensReleases =
    id === "fixVersions" &&
    value?.kind === "choices" &&
    value.content.some(({ id }) => releases.has(id));
  const content = value ? <Value value={value} type={field.type} /> : <None />;
  const shown = opensReleases ? (
    // All of them have to be in reach, so they take more rows instead of being cut off.
    <>
      {title}
      <FixVersions versions={value.content} releases={releases} />
    </>
  ) : title ? (
    <>
      {title}
      <Short text={value ? valueText(value, field.type) : ""}>{content}</Short>
    </>
  ) : (
    content
  );
  if (!known || !isEditable(known, value)) return shown;
  const label = `Change ${name}`;
  const change = (event: MouseEvent) =>
    actions.shell.pick({ ...known, name, value }, issue, event.currentTarget);
  // A click opens the link or the release, so changing it has a button of its own. It is the same one
  // as without them, because it has the focus while the user adds the first release.
  const opens = value?.kind === "url" || opensReleases;
  return (
    <div className={opens ? "with-edit" : undefined} data-field={id}>
      {opens && shown}
      <button type="button" aria-label={opens ? label : undefined} {...tip(label)} onClick={change}>
        {opens ? <EditIcon /> : shown}
      </button>
    </div>
  );
}

interface FixVersionsProps {
  versions: Choice[];
  /** The IDs of those that a click can open. */
  releases: ReadonlySet<string>;
}

function FixVersions({ versions, releases }: FixVersionsProps) {
  const { shell } = useActions();
  const look = versions.length > 1 ? "label" : undefined;
  return (
    <span className="values">
      {versions.map(({ id, name }) =>
        releases.has(id) ? (
          <button
            key={id}
            type="button"
            className={look}
            {...tip("Open release")}
            onClick={(event) => shell.showList({ kind: "release", id }, isForTab(event))}
          >
            <Short text={name} />
          </button>
        ) : (
          <span key={id} className={look}>
            {name}
          </span>
        ),
      )}
    </span>
  );
}

interface LongFieldProps {
  field: LongTextOfIssue;
  details: IssueDetails;
  people: People;
  isEditing: boolean;
  onEdit: () => void;
  onLeave: () => void;
  editor: RefObject<EditorHandle | null>;
}

/** A field that needs the whole width, with a title of its own. */
export function LongField({ field, editor, ...props }: LongFieldProps) {
  const { id, name, type, text, canEdit } = field;
  return (
    <section className="content-section" aria-label={name}>
      <h2>{name}</h2>
      <LongText
        {...props}
        label={name}
        draft={id}
        text={text}
        toEdit={(text) => ({
          field: "field",
          value: { id, name, type, value: text && { kind: "longText", content: text } },
        })}
        canEdit={canEdit && isCurrent(props.details)}
        field={editor}
      />
    </section>
  );
}

export interface LongTextOfIssue extends Field {
  text: AdfNode | null;
  canEdit: boolean;
}

/**
 * The long texts that belong to the issue, those that the user can add, and those that the user has
 * begun before the issue lost the field.
 */
export function longTextsOf(
  content: Content | null | undefined,
  drafts: Draft[],
): LongTextOfIssue[] {
  const { used, others } = sortFields(content);
  const inForm = content?.form?.fields ?? [];
  const isEmpty = (field: Field | FilledField): field is Field => !("value" in field);
  const texts = [...used, ...others.filter(isEmpty)].flatMap((field) => {
    const text = "value" in field ? field.value : null;
    if (text ? text.kind !== "longText" : field.type !== "longText") return [];
    const known = inForm.find(({ id }) => id === field.id);
    return {
      id: field.id,
      name: field.name,
      type: field.type,
      text: text?.kind === "longText" ? text.content : null,
      canEdit: known?.type === "longText",
    };
  });
  const lost = drafts.flatMap(({ before }) => {
    if (before?.field !== "field" || texts.some(({ id }) => id === before.value.id)) return [];
    const { id, name, type } = before.value;
    return { id, name, type, text: null, canEdit: false };
  });
  return [...texts, ...lost];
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
  // The reporter has a row of its own.
  const isEmpty = ({ id }: Field) => id !== "reporter" && !fields.some((field) => field.id === id);
  return {
    used: fields.filter(isUsed),
    others: [...fields.filter((field) => !isUsed(field)), ...(form?.fields.filter(isEmpty) ?? [])],
  };
}

export type ShownField = Field & { value?: FieldValue };

export interface ShownTab {
  name: string;
  fields: ShownField[];
}

/**
 * The tabs behind the first one, with their fields. A field that has a row of its own stays there,
 * and a tab without any other field is left out.
 */
export function tabsOf(details: IssueDetails | null | undefined): ShownTab[] {
  const { used, others } = sortFields(details?.content);
  const known = new Map<string, ShownField>([...used, ...others].map((field) => [field.id, field]));
  return (details?.tabs?.slice(1) ?? [])
    .map(({ name, fields }) => ({ name, fields: fields.flatMap((id) => known.get(id) ?? []) }))
    .filter(({ fields }) => fields.length > 0);
}

/** The one of these tabs that has the field. `undefined` for the first tab, which is not among them. */
export const tabOf = (tabs: ShownTab[], fieldId: string) =>
  tabs.find(({ fields }) => fields.some(({ id }) => id === fieldId));

function Value({ value, type }: { value: FieldValue; type: Field["type"] }) {
  const actions = useActions();
  switch (value.kind) {
    case "text":
      return <span className="plain-text">{value.content}</span>;
    case "url":
      return <ExternalLink url={value.content}>{value.content}</ExternalLink>;
    case "people":
      return (
        <span className="values">
          {value.content.map((person, index) => (
            <PersonName key={person.id || index} person={person} />
          ))}
        </span>
      );
    case "choices": {
      const isOne = value.content.length === 1 && type !== "labels";
      if (isOne || type === "cascade") return valueText(value, type);
      return (
        <span className="values">
          <Labels names={value.content.map(({ name }) => name)} />
        </span>
      );
    }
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
          <span className="muted">{valueText(value, type)}</span>
        </button>
      );
    default:
      return valueText(value, type);
  }
}
