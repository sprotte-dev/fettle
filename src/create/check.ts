import type {
  CreateField,
  CreateForm,
  CreateType,
  FieldValue,
  FilledField,
  NewIssue,
  Project,
} from "../backend";
import { trim } from "../editor/document";
import { replaceWaiting, waitingPictures } from "../editor/pictures";
import { missingIn, REQUIRED, toSend, valueOf } from "../shared/filled";
import { isIn, type Draft } from "./newIssue";

/** Jira does not accept more. */
const LONGEST_SUMMARY = 255;

export const hasField = (form: CreateForm, type: CreateType, field: CreateField) =>
  form.fields.includes(field) || (field === "parent" && type.isSubtask);

/** The default values of Jira, and the release that Fettle proposes. */
export const defaultsOf = (
  { release }: Draft,
  { defaults }: CreateForm,
): Record<string, FieldValue> =>
  release ? { ...defaults, fixVersions: { kind: "choices", content: [release] } } : defaults;

/** Adds the default values of all fields that the user has left alone. */
export function withDefaults(draft: Draft, form: CreateForm): Draft {
  const { others } = form;
  const defaults = defaultsOf(draft, form);
  const defaultOf = (id: string) => (isIn(draft.emptied, id) ? undefined : defaults[id]);
  const description = defaultOf("description");
  // Jira does not allow an empty priority.
  const { priority } = defaults;
  const untouched = others.flatMap(({ id, name, type }): FilledField[] => {
    const value = valueOf(draft.fields, id) ? undefined : defaultOf(id);
    return value ? [{ id, name, type, value }] : [];
  });
  return {
    ...draft,
    description:
      draft.description ?? (description?.kind === "longText" ? description.content : null),
    priority: draft.priority ?? (priority?.kind === "choices" ? priority.content[0] : null),
    fields: [...draft.fields, ...untouched],
  };
}

/** The emptied fields that Jira would fill in, by whether Fettle can tell it to leave them empty. */
export function emptiedIn({ emptied }: Draft, { defaults }: CreateForm) {
  const relevant = emptied.filter(({ id }) => defaults[id]);
  return {
    staysEmpty: relevant.filter(({ type }) => type === "choice"),
    isRefilled: relevant.filter(({ type }) => type !== "choice"),
  };
}

/** Pictures can only follow once there is an issue. Until then, an empty line is in their place. */
export const withoutPictures = (text: Draft["description"]) =>
  trim(text && replaceWaiting(text, () => ({ type: "paragraph" })));

/**
 * What Jira gets, and what has to be different before, by the ID of the field. The draft already
 * has the default values.
 */
export function check(draft: Draft, project: Project, type: CreateType, form: CreateForm) {
  const has = (field: CreateField) => hasField(form, type, field);
  const { assignee, priority, labels, parent } = draft;
  const summary = draft.summary.trim();
  const issue: NewIssue = {
    project,
    kind: { id: type.id, name: type.name, isSubtask: type.isSubtask },
    summary,
    description: has("description") ? withoutPictures(draft.description) : null,
    assignee: has("assignee") ? assignee : null,
    priority: has("priority") ? priority : null,
    labels: has("labels") ? labels : [],
    parent:
      has("parent") && parent ? { id: parent.id, key: parent.key, summary: parent.summary } : null,
    fields: toSend(draft.fields, form.others),
    emptied: emptiedIn(draft, form).staysEmpty,
    needsReporter: form.needsReporter,
  };

  const isEmpty = (field: CreateField) => {
    const value = issue[field];
    return Array.isArray(value) ? value.length === 0 : !value;
  };
  const problems: Record<string, string> = missingIn(issue.fields, form.others);
  for (const field of form.required.filter(isEmpty)) problems[field] = REQUIRED;
  if (problems.description && waitingPictures(draft.description).length > 0) {
    problems.description = "Jira requires some text here, because pictures only follow later.";
  }
  if (!summary) problems.summary = "The summary cannot be empty.";
  if (summary.length > LONGEST_SUMMARY) {
    problems.summary = `Jira allows ${LONGEST_SUMMARY} characters, this has ${summary.length}.`;
  }
  return { issue, problems };
}
