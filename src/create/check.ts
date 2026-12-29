import type { CreateField, CreateForm, CreateType, NewIssue, Project } from "../backend";
import { trim } from "../editor/document";
import { missingIn, REQUIRED, toSend } from "../shared/filled";
import type { Draft } from "./newIssue";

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
    fields: toSend(draft.fields, form.others),
    needsReporter: form.needsReporter,
  };

  const isEmpty = (field: CreateField) => {
    const value = issue[field];
    return Array.isArray(value) ? value.length === 0 : !value;
  };
  const problems: Record<string, string> = missingIn(issue.fields, form.others);
  for (const field of form.required.filter(isEmpty)) problems[field] = REQUIRED;
  if (!summary) problems.summary = "The summary cannot be empty.";
  if (summary.length > LONGEST_SUMMARY) {
    problems.summary = `Jira allows ${LONGEST_SUMMARY} characters, this has ${summary.length}.`;
  }
  return { issue, problems };
}
