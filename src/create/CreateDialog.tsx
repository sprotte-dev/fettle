import {
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import {
  createForm,
  createTypes,
  loadCreateForm,
  loadCreateTypes,
  openProjectInJira,
  parentsInProject,
  peopleInProject,
  type CreateField,
  type Creation,
  type Issue,
  type NewIssue,
  type ProjectChoice,
} from "../backend";
import { isBlank, trim } from "../editor/document";
import { Editor, type EditorHandle, type People } from "../editor/Editor";
import { ACTIONS, actionKey, isActionKey, useActions } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { CloseIcon } from "../shared/icons";
import { isComposing } from "../shared/keys";
import { LabelChoices, ParentChoices } from "../shared/pickers";
import { Popover } from "../shared/Popover";
import { tip } from "../shared/Tooltip";
import type { Start } from "./Create";
import { lastUsed, remember } from "./lastUsed";
import { blank, hasContent, NewIssueContext, type Draft } from "./newIssue";
import { AssigneePicker, PriorityPicker, ProjectPicker, TypePicker } from "./pickers";
import { fittingTypes, parentTypes, pickType } from "./types";
import { useOffer } from "./useOffer";

const SIZE = { width: 640, height: 480 };
/** Jira does not accept more. */
const LONGEST_SUMMARY = 255;

const NAMES: Record<Choosable, string> = {
  assignee: "Assignee",
  priority: "Priority",
  labels: "Labels",
  parent: "Parent",
};
const CHOOSABLE = Object.keys(NAMES) as Choosable[];

type Choosable = Exclude<CreateField, "summary" | "description">;

interface Props {
  start: Start;
  projects: ProjectChoice[];
  current: ProjectChoice | undefined;
  /** Follows what becomes of the issue, also after the dialog is closed. */
  onSent: (work: Promise<Creation | undefined>) => void;
  onClose: () => void;
}

export function CreateDialog({ start, projects, current, onSent, onClose }: Props) {
  const newIssue = use(NewIssueContext);
  const { shell } = useActions();
  const state = useSyncExternalStore(newIssue.subscribe, newIssue.read);
  const { draft, phase, problem, problems, storageError } = state;
  const [last] = useState(lastUsed);
  const [picker, setPicker] = useState<{ what: "project" | "type" | Choosable; anchor: Element }>();
  const summaryField = useRef<HTMLTextAreaElement>(null);
  const descriptionField = useRef<EditorHandle>(null);
  const isLocked = phase !== "editing" || !draft;

  const lastProject = projects.find(({ id }) => id === last.projectId);
  const ordered = [...new Set([current, lastProject, ...projects])].filter((p) => p !== undefined);

  const { parent: startParent } = start;
  const fresh = () => {
    if (startParent) {
      return blank(startParent.project, toParent(startParent));
    }
    const [first] = ordered;
    return blank(first ? { id: first.id, key: first.key, name: first.name } : null);
  };
  const begin = useEffectEvent(() => newIssue.begin(fresh()));
  useEffect(() => {
    begin();
    return () => {
      newIssue.flush();
    };
  }, [newIssue]);

  const isReady = Boolean(draft);
  useEffect(() => {
    const field = summaryField.current!;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [isReady]);

  const project = draft?.project ?? undefined;
  const types = useOffer(
    project?.id,
    () => createTypes(project!.id),
    () => loadCreateTypes(project!.id),
  );
  const parentKind = draft?.parent ? draft.parent.kind : undefined;
  const type =
    types.value && draft ? pickType(types.value, parentKind, draft.kind, last.type) : undefined;
  const form = useOffer(
    project && type && `${project.id} ${type.id}`,
    () => createForm(project!.id, type!.id),
    () => loadCreateForm(project!.id, type!.id),
  );
  /** Until Jira has said what it asks for, only the texts are there, so that typing can begin. */
  const has = (field: CreateField) =>
    form.value
      ? form.value.fields.includes(field) || (field === "parent" && type!.isSubtask)
      : field === "summary" || field === "description";

  const isReplaceable =
    phase === "editing" &&
    startParent !== undefined &&
    hasContent(draft) &&
    draft?.parent?.id !== startParent.id;
  const unsupported = form.value?.unsupported ?? [];
  const isAsking =
    project && (!types.value || (type && !form.value)) && !types.error && !form.error;
  const canCreate = Boolean(form.value) && unsupported.length === 0;
  const leftOut =
    form.value && draft
      ? (["description", ...CHOOSABLE] as const).filter((field) => {
          const isSet =
            field === "description" ? !isBlank(draft.description) : describe(draft, field);
          return isSet && !has(field);
        })
      : [];

  // What had the focus can be gone, like a description that the chosen type does not have.
  useEffect(() => {
    if (document.activeElement === document.body) summaryField.current!.focus();
  }, [form.value, phase, picker]);

  const people: People | undefined = project && {
    saved: () => peopleInProject(project),
    // Jira only finds others for an issue that is there already.
    find: () => Promise.resolve([]),
  };

  /** What Jira gets, or nothing when something is missing. */
  function complete(): NewIssue | undefined {
    if (!draft || !project || !type || !form.value || !canCreate) return;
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
        has("parent") && parent
          ? { id: parent.id, key: parent.key, summary: parent.summary }
          : null,
      needsReporter: form.value.needsReporter,
    };
    const isEmpty = (field: CreateField) => {
      const value = issue[field];
      return Array.isArray(value) ? value.length === 0 : !value;
    };
    const missing = form.value.required.filter(isEmpty);
    const found = Object.fromEntries(missing.map((field) => [field, "Jira requires this."]));
    if (!summary) found.summary = "The summary cannot be empty.";
    if (summary.length > LONGEST_SUMMARY) {
      found.summary = `Jira allows ${LONGEST_SUMMARY} characters, this has ${summary.length}.`;
    }
    if (Object.keys(found).length === 0) return issue;
    newIssue.complain(found);
    if (found.summary) summaryField.current?.focus();
  }

  function send(isAgain = false) {
    if (phase !== (isAgain ? "unknown" : "editing")) return;
    const issue = complete();
    if (!issue) return;
    remember(issue);
    onSent(newIssue.create(issue, isAgain));
  }

  async function discard() {
    await newIssue.discard();
    if (!newIssue.read().draft) onClose();
  }

  async function replace() {
    await newIssue.discard();
    await newIssue.begin(fresh());
    summaryField.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (isComposing(event.nativeEvent)) return;
    if (isActionKey(event, "send")) {
      send();
    } else if (event.key === "Enter" && event.target === summaryField.current) {
      descriptionField.current?.focus();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function choose(change: Partial<Draft>) {
    newIssue.change(change);
    setPicker(undefined);
  }

  const button = (what: "project" | "type", label: string, isMissing: boolean) => (
    <button
      type="button"
      className={isMissing ? undefined : "set"}
      aria-haspopup="dialog"
      aria-disabled={isLocked}
      {...tip(what === "project" ? "Choose project" : "Choose type")}
      onClick={(event) => !isLocked && setPicker({ what, anchor: event.currentTarget })}
    >
      {label}
    </button>
  );

  const pickerProps = picker && {
    anchor: picker.anchor,
    onClose: () => setPicker(undefined),
  };

  return (
    <>
      <Popover
        label="New issue"
        className="create"
        size={SIZE}
        onKeyDown={onKeyDown}
        onClose={onClose}
      >
        <div className="create-content" aria-busy={phase === "sending" || phase === "looking"}>
          <header>
            {button("project", project?.name ?? "Choose project", !project)}
            <span className="muted">›</span>
            {button("type", type?.name ?? draft?.kind?.name ?? "Type", !type)}
            <span className="space" />
            <button
              type="button"
              className="icon-button"
              aria-label="Close"
              {...tip("Close and keep it for later", "close")}
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </header>

          <div className="body">
            {isReplaceable && (
              <p className="note">
                <span>This is your unfinished issue.</span>
                <button type="button" onClick={replace}>
                  Discard it and create a subtask of {startParent.key}
                </button>
              </p>
            )}

            <textarea
              ref={summaryField}
              className="summary"
              rows={1}
              aria-label="Summary"
              placeholder="Summary"
              readOnly={isLocked}
              value={draft?.summary ?? ""}
              onChange={(event) =>
                newIssue.change({ summary: event.target.value.replace(/\s*\n\s*/g, " ") })
              }
            />
            <Problem text={problems.summary} />

            {has("description") && (
              <Editor
                ref={descriptionField}
                label="Description"
                placeholder="Description"
                value={draft?.description ?? null}
                onChange={(description) => newIssue.change({ description })}
                people={people}
                onSend={() => send()}
                onCancel={onClose}
                isReadOnly={isLocked}
              />
            )}
            <Problem text={problems.description} />

            {form.value && draft && (
              <div className="values">
                {CHOOSABLE.filter(has).map((field) => {
                  const value = describe(draft, field);
                  return (
                    <button
                      key={field}
                      type="button"
                      className={value ? "set" : undefined}
                      aria-label={`${NAMES[field]}: ${value ?? "not set"}`}
                      aria-haspopup="dialog"
                      aria-disabled={isLocked}
                      {...tip(value ? NAMES[field] : `Choose ${NAMES[field].toLowerCase()}`)}
                      onClick={(event) =>
                        !isLocked && setPicker({ what: field, anchor: event.currentTarget })
                      }
                    >
                      {field === "assignee" && draft.assignee ? (
                        <PersonName person={draft.assignee} />
                      ) : (
                        (value ?? NAMES[field])
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {CHOOSABLE.map((field) => (
              <Problem key={field} text={problems[field] && `${NAMES[field]}: ${problems[field]}`} />
            ))}

            {leftOut.length > 0 && (
              <p className="muted">
                {type!.name} has no {leftOut.join(" and no ")} in Jira, so yours will not be sent.
              </p>
            )}
            {project && type && unsupported.length > 0 && (
              <p className="note">
                <span>
                  {type.name} also needs {unsupported.join(" and ")}, which Fettle cannot fill in. Create
                  it in Jira or choose another type.
                </span>
                <button type="button" onClick={() => shell.tell(openProjectInJira(project.id))}>
                  Open {project.name} in Jira
                </button>
              </p>
            )}
            {types.value?.length === 0 && !types.error && (
              <p className="muted">You are not allowed to create issues in this project.</p>
            )}
            {draft?.parent && types.value && types.value.length > 0 && !type && (
              <p className="muted">
                {project!.name} has no type of issue that can belong to {draft.parent.key}.
              </p>
            )}
            {draft && !project && projects.length === 0 && (
              <p className="note">
                <span>Fettle shows no projects yet.</span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    shell.toggleProjects();
                  }}
                >
                  Choose projects
                </button>
              </p>
            )}
            <Problem text={otherProblems(problems)} />
            <Problem text={phase === "unknown" ? undefined : problem} />
            <Problem text={types.error ?? form.error} hint="What you type is kept." />
            <Problem
              text={
                storageError &&
                (draft === undefined
                  ? `Fettle cannot check for an unfinished issue: ${storageError}`
                  : `This is not saved yet: ${storageError}`)
              }
            />
          </div>

          {phase === "unknown" || phase === "looking" ? (
            <footer className="lost">
              <p role="alert">
                {state.isMissing
                  ? "Jira does not show the issue. A new one can take a moment to appear."
                  : "Fettle does not know whether Jira has created this issue, because the answer got lost."}
                {problem && <span className="muted"> {problem}</span>}
              </p>
              <button type="button" className="main" onClick={() => onSent(newIssue.look())}>
                {phase === "looking" ? "Looking" : state.isMissing ? "Look again" : "Look for it"}
              </button>
              {state.isMissing && (
                <button type="button" aria-disabled={!canCreate} onClick={() => send(true)}>
                  Create again
                </button>
              )}
              <button type="button" onClick={discard}>
                Discard
              </button>
            </footer>
          ) : (
            <footer>
              {hasContent(draft) && phase === "editing" && (
                <button type="button" onClick={discard}>
                  Discard
                </button>
              )}
              <span className="space" />
              {isAsking && (
                <span className="muted" role="status">
                  Asking Jira what it needs
                </span>
              )}
              <button
                type="button"
                className="main"
                aria-disabled={isLocked || !canCreate}
                onClick={() => send()}
              >
                {phase === "sending" ? "Creating" : "Create"} <kbd>{actionKey(ACTIONS.send)}</kbd>
              </button>
            </footer>
          )}
        </div>
      </Popover>

      {/* Next to the dialog, so that it does not get their keys. */}
      {pickerProps && draft && picker.what === "project" && (
        <ProjectPicker
          projects={ordered}
          onChoose={(project) =>
            choose(
              project.id === draft.project?.id
                ? {}
                : { project, parent: null, priority: null, assignee: null },
            )
          }
          {...pickerProps}
        />
      )}
      {pickerProps && types.value && picker.what === "type" && (
        <TypePicker
          types={fittingTypes(types.value, parentKind)}
          onChoose={({ id, name, isSubtask }) => choose({ kind: { id, name, isSubtask } })}
          {...pickerProps}
        />
      )}
      {pickerProps && draft && project && picker.what === "assignee" && (
        <AssigneePicker
          project={project}
          current={draft.assignee}
          onChoose={(assignee) => choose({ assignee })}
          {...pickerProps}
        />
      )}
      {pickerProps && draft && form.value && picker.what === "priority" && (
        <PriorityPicker
          priorities={form.value.priorities}
          current={draft.priority}
          onChoose={(priority) => choose({ priority })}
          {...pickerProps}
        />
      )}
      {pickerProps && draft && picker.what === "labels" && (
        <LabelChoices
          label="Labels"
          chosen={draft.labels}
          onToggle={(label) => {
            const { labels } = newIssue.read().draft!;
            const others = labels.filter((other) => other !== label);
            newIssue.change({
              labels: others.length < labels.length ? others : [...labels, label],
            });
          }}
          {...pickerProps}
        />
      )}
      {pickerProps && draft && project && type && picker.what === "parent" && (
        <ParentChoices
          label="Parent"
          search={(query) => {
            const preferred = parentTypes(types.value!, type).map(({ id }) => id);
            return parentsInProject(project.id, preferred, query);
          }}
          current={draft.parent}
          canRemove
          onChoose={(parent) => choose({ parent: parent && toParent(parent) })}
          {...pickerProps}
        />
      )}
    </>
  );
}

function Problem({ text, hint }: { text: string | undefined; hint?: string }) {
  return (
    text && (
      <p className="problem" role="alert">
        {text} {hint}
      </p>
    )
  );
}

const toParent = ({ id, key, summary, kind }: Issue) => ({ id, key, summary, kind });

function describe(draft: Draft, field: Choosable) {
  switch (field) {
    case "assignee":
      return draft.assignee?.name;
    case "priority":
      return draft.priority?.name;
    case "labels":
      return draft.labels.join(", ") || undefined;
    case "parent":
      return draft.parent ? `${draft.parent.key} ${draft.parent.summary}` : undefined;
  }
}

/** Reasons for fields that have no place in the dialog. */
const otherProblems = (problems: Record<string, string>) =>
  Object.entries(problems)
    .filter(([field]) => field !== "summary" && field !== "description" && !(field in NAMES))
    .map(([, reason]) => reason)
    .join(" ") || undefined;
