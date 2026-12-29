import type {
  CreateField,
  CreateForm,
  CreateType,
  FilledField,
  NewIssue,
  Project,
} from "../backend";
import { trim } from "../editor/document";
import { valueOf, type Draft } from "./newIssue";

/** Jira does not accept more. */
const LONGEST_SUMMARY = 255;

export const hasField = (form: CreateForm, type: CreateType, field: CreateField) =>
  form.fields.includes(field) || (field === "parent" && type.isSubtask);

/** What Jira gets, and what has to be different before, by the ID of the field. */
export function check(draft: Draft, project: Project, type: CreateType, form: CreateForm) {
  const has = (field: CreateField) => hasField(form, type, field);
  const { assignee, priority, labels, parent } = draft;
  const summary = draft.summary.trim();
  const issue: NewIssue = {
    project,
    kind: { id: type.id, name: type.name, isSubtask: type.isSubtask },
    summary,
    description: has("description") ? trim(draft.description) : null,
    assignee: has("assignee") ? assignee : null,
    priority: has("priority") ? priority : null,
    labels: has("labels") ? labels : [],
    parent:
      has("parent") && parent ? { id: parent.id, key: parent.key, summary: parent.summary } : null,
    fields: draft.fields
      .filter(({ id }) => form.others.some((field) => field.id === id))
      .flatMap(toSend),
    needsReporter: form.needsReporter,
  };

  const isEmpty = (field: CreateField) => {
    const value = issue[field];
    return Array.isArray(value) ? value.length === 0 : !value;
  };
  const missing = [
    ...form.required.filter(isEmpty),
    ...form.others
      .filter(({ id, isRequired }) => isRequired && !valueOf(issue.fields, id))
      .map(({ id }) => id),
  ];
  const problems = Object.fromEntries(missing.map((field) => [field, "Jira requires this."]));
  if (!summary) problems.summary = "The summary cannot be empty.";
  if (summary.length > LONGEST_SUMMARY) {
    problems.summary = `Jira allows ${LONGEST_SUMMARY} characters, this has ${summary.length}.`;
  }
  return { issue, problems };
}

/** Nothing when a long text only has empty lines. */
function toSend(field: FilledField): FilledField[] {
  if (field.value.kind !== "longText") return [field];
  const content = trim(field.value.content);
  return content ? [{ ...field, value: { kind: "longText", content } }] : [];
}
