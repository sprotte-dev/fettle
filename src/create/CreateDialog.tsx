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
  findOptionsForNew,
  findPeopleInProject,
  loadCreateForm,
  loadCreateTypes,
  openProjectInJira,
  optionsForNew,
  parentsInProject,
  peopleInProject,
  type CreateField,
  type Creation,
  type FieldType,
  type FieldValue,
  type FormField,
  type Issue,
  type ProjectChoice,
  type Release,
} from "../backend";
import { isBlank } from "../editor/document";
import { Editor, type EditorHandle, type People } from "../editor/Editor";
import { ACTIONS, actionKey, isActionKey, useActions } from "../shared/actions";
import { PersonName } from "../shared/Avatar";
import { CloseIcon } from "../shared/icons";
import { isPerson } from "../shared/fieldText";
import { valueOf } from "../shared/filled";
import {
  FieldButton,
  LongText,
  MoreFieldsPicker,
  OtherFieldButton,
  OtherFieldPicker,
  PickerButton,
} from "../shared/FormFields";
import { GrowingTextarea } from "../shared/GrowingTextarea";
import { isComposing } from "../shared/keys";
import { LabelChoices, ParentChoices } from "../shared/pickers";
import { Popover } from "../shared/Popover";
import { Problem } from "../shared/Problem";
import type { AdfNode } from "../shared/RichText";
import { MemoryContext } from "../shared/saved";
import { tip } from "../shared/Tooltip";
import type { OptionSource } from "../shared/ValueInput";
import { check, defaultsOf, emptiedIn, hasField, withDefaults } from "./check";
import type { Start } from "./Create";
import { lastUsed, remember } from "./lastUsed";
import { blank, hasContent, NewIssueContext, type Draft } from "./newIssue";
import { AssigneePicker, PriorityPicker, ProjectPicker, TypePicker } from "./pickers";
import { fittingTypes, parentTypes, pickType } from "./types";
import { useNewPictures } from "./useNewPictures";
import { useOffer } from "./useOffer";

const NAMES: Record<Choosable, string> = {
  assignee: "Assignee",
  priority: "Priority",
  labels: "Labels",
  parent: "Parent",
};
/** What a button opens. Fields without a place of their own are there as a whole. */
type What = "project" | "type" | "more" | Choosable | FormField;

const CHOOSABLE = Object.keys(NAMES) as Choosable[];

type Choosable = Exclude<CreateField, "summary" | "description">;

/** What each project has for itself. */
const OF_PROJECT: FieldType[] = ["components", "version", "versions", "sprint"];

interface Props {
  start: Start;
  projects: ProjectChoice[];
  current: ProjectChoice | undefined;
  /** The release on the screen. */
  release: Release | undefined;
  /**
   * Follows what becomes of the issue, also after the dialog is closed. `description` still has the
   * pictures, which Jira does not get with the issue.
   */
  onSent: (work: Promise<Creation | undefined>, description: AdfNode | null) => void;
  onClose: () => void;
}

export function CreateDialog({ start, projects, current, release, onSent, onClose }: Props) {
  const memory = use(MemoryContext);
  const { account } = memory;
  const newIssue = use(NewIssueContext);
  const { shell } = useActions();
  const state = useSyncExternalStore(newIssue.subscribe, newIssue.read);
  const { draft, phase, problem, problems, storageError } = state;
  const [last] = useState(() => lastUsed(memory));
  const [picker, setPicker] = useState<{ what: What; anchor: Element }>();
  /** The long texts that stay in sight although they are empty. */
  const [opened, setOpened] = useState<string[]>([]);
  /** The long text that the user has just asked for. */
  const [asked, setAsked] = useState<string>();
  const summaryField = useRef<HTMLTextAreaElement>(null);
  const descriptionField = useRef<EditorHandle>(null);
  const isLocked = phase !== "editing" || !draft;

  const lastProject = projects.find(({ id }) => id === last.projectId);
  const ordered = [...new Set([current, lastProject, ...projects])].filter((p) => p !== undefined);

  const { parent: startParent } = start;
  const fresh = () => {
    const [first] = ordered;
    const project = startParent ? startParent.project : first && toProject(first);
    // The parent can belong to another project than the page behind it.
    const isOffered = release && !release.isArchived && release.projectId === project?.id;
    return blank(
      project ?? null,
      startParent && toParent(startParent),
      isOffered ? { id: release.id, name: release.name } : null,
    );
  };
  const begin = useEffectEvent(() => newIssue.begin(fresh()));
  useEffect(() => {
    void begin();
    return () => {
      void newIssue.flush();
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
    () => createTypes(account, project!.id),
    () => loadCreateTypes(account, project!.id),
  );
  const parentKind = draft?.parent ? draft.parent.kind : undefined;
  const type =
    types.value && draft ? pickType(types.value, parentKind, draft.kind, last.type) : undefined;
  const form = useOffer(
    project && type && `${project.id} ${type.id}`,
    () => createForm(account, project!.id, type!.id),
    () => loadCreateForm(account, project!.id, type!.id),
  );
  /** Until Jira has said what it asks for, only the texts are there, so that typing can begin. */
  const has = (field: CreateField) =>
    form.value
      ? hasField(form.value, type!, field)
      : field === "summary" || field === "description";

  /** With the default values, which are not part of the draft. */
  const filled = draft && form.value ? withDefaults(draft, form.value) : draft;
  const defaults = draft && form.value ? defaultsOf(draft, form.value) : {};
  const fields = filled?.fields ?? [];
  const others = form.value?.others ?? [];
  const isShown = ({ id, isRequired }: FormField) =>
    isRequired || valueOf(fields, id) !== undefined || opened.includes(id);
  const longTexts = others.filter((field) => field.type === "longText" && isShown(field));
  const shown = others.filter((field) => field.type !== "longText" && isShown(field));
  const optional = others.filter((field) => !isShown(field));

  const isReplaceable =
    phase === "editing" &&
    startParent !== undefined &&
    hasContent(draft) &&
    draft?.parent?.id !== startParent.id;
  const unsupported = form.value?.unsupported ?? [];
  const isAsking =
    project && (!types.value || (type && !form.value)) && !types.error && !form.error;
  /** Nothing when the type has none, and then its pictures do not count either. */
  const description = (has("description") && filled?.description) || null;
  const { pictures, isMissing: lacksPictures } = useNewPictures(
    description,
    form.value?.hasCustomers,
    isLocked,
  );
  const canCreate = Boolean(form.value) && unsupported.length === 0 && !lacksPictures;
  const leftOut =
    form.value && draft
      ? [
          ...(["description", ...CHOOSABLE] as const).filter((field) => {
            const isSet =
              field === "description" ? !isBlank(draft.description) : describe(draft, field);
            return isSet && !has(field);
          }),
          ...draft.fields
            .filter(({ id }) => !others.some((field) => field.id === id))
            .map(({ name }) => name),
        ]
      : [];
  const refilled = draft && form.value ? emptiedIn(draft, form.value).isRefilled : [];

  // What had the focus can be gone, like a description that the chosen type does not have.
  useEffect(() => {
    if (document.activeElement === document.body) summaryField.current!.focus();
  }, [form.value, phase, picker]);

  const people: People | undefined = project && {
    scope: project.id,
    saved: () => peopleInProject(account, project),
    find: (query) => findPeopleInProject(account, project, query),
  };

  /** What Jira gets, or nothing when something is missing. */
  function complete() {
    if (!filled || !project || !type || !form.value || !canCreate) return;
    const { issue, problems } = check(filled, project, type, form.value);
    if (Object.keys(problems).length === 0) return issue;
    newIssue.complain(problems);
    if (problems.summary) summaryField.current?.focus();
  }

  const sentText = () => (newIssue.sentText === undefined ? description : newIssue.sentText);

  function send(isAgain = false) {
    if (phase !== (isAgain ? "unknown" : "editing")) return;
    const issue = complete();
    if (!issue) return;
    remember(memory, issue);
    newIssue.sentText = (isAgain && newIssue.sentText) || description;
    onSent(newIssue.create(issue, isAgain), sentText());
  }

  async function discard() {
    await newIssue.discard();
    if (!newIssue.read().draft) onClose();
  }

  async function replace() {
    await newIssue.discard();
    await newIssue.begin(fresh());
    setOpened([]);
    setAsked(undefined);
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
    // The form of another type must not take the focus.
    setAsked(undefined);
  }

  const button = (what: "project" | "type", label: string, isMissing: boolean) => (
    <PickerButton
      className={isMissing ? undefined : "set"}
      isLocked={isLocked}
      {...tip(what === "project" ? "Choose project" : "Choose type")}
      onOpen={(anchor) => setPicker({ what, anchor })}
    >
      {label}
    </PickerButton>
  );

  const pickerProps = picker && {
    anchor: picker.anchor,
    onClose: () => setPicker(undefined),
  };

  const otherProps = pickerProps &&
    project &&
    type && {
      ...pickerProps,
      valueOf: ({ id }: FormField) => valueOf(fields, id),
      optionsOf: (field: FormField): OptionSource =>
        isPerson(field.type)
          ? { known: people!.saved, find: people!.find }
          : {
              known: () => optionsForNew(account, project.id, type.id, field.id),
              find: (query) => findOptionsForNew(account, project.id, type.id, field, query),
            },
      onChange: (field: FormField, update: (value?: FieldValue) => FieldValue | null) =>
        newIssue.changeField(field, update, defaults[field.id]),
    };

  return (
    <>
      <Popover label="New issue" className="create" onKeyDown={onKeyDown} onClose={onClose}>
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

            <GrowingTextarea
              ref={summaryField}
              className="summary"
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
                value={description}
                onChange={(description) =>
                  newIssue.changeDescription(description, defaults.description)
                }
                people={people}
                pictures={pictures}
                onSend={() => send()}
                onCancel={onClose}
                isReadOnly={isLocked}
              />
            )}
            <Problem text={problems.description} />

            {longTexts.map((field) => (
              <LongText
                key={field.id}
                field={field}
                value={valueOf(fields, field.id)}
                problem={problems[field.id]}
                people={people}
                isLocked={isLocked}
                takesFocus={field.id === asked}
                onChange={(value) => {
                  // It stays while the user writes it anew.
                  if (!opened.includes(field.id)) setOpened([...opened, field.id]);
                  newIssue.changeField(field, () => value, defaults[field.id]);
                }}
                onSend={() => send()}
                onCancel={onClose}
              />
            ))}

            {form.value && filled && (
              <div className="values">
                {CHOOSABLE.filter(has).map((field) => {
                  const value = describe(filled, field);
                  return (
                    <FieldButton
                      key={field}
                      name={NAMES[field]}
                      value={value}
                      isRequired={form.value!.required.includes(field)}
                      isLocked={isLocked}
                      onOpen={(anchor) => setPicker({ what: field, anchor })}
                    >
                      {field === "assignee" && filled.assignee ? (
                        <PersonName person={filled.assignee} />
                      ) : undefined}
                    </FieldButton>
                  );
                })}
                {shown.map((field) => (
                  <OtherFieldButton
                    key={field.id}
                    field={field}
                    value={valueOf(fields, field.id)}
                    isLocked={isLocked}
                    onOpen={(anchor) => setPicker({ what: field, anchor })}
                  />
                ))}
                {optional.length > 0 && (
                  <PickerButton
                    className="more"
                    isLocked={isLocked}
                    onOpen={(anchor) => setPicker({ what: "more", anchor })}
                  >
                    More fields
                  </PickerButton>
                )}
              </div>
            )}
            {CHOOSABLE.map((field) => (
              <Problem
                key={field}
                text={problems[field] && `${NAMES[field]}: ${problems[field]}`}
              />
            ))}
            {others
              .filter(({ id }) => problems[id] && !longTexts.some((field) => field.id === id))
              .map(({ id, name }) => (
                <Problem key={id} text={`${name}: ${problems[id]}`} />
              ))}

            {leftOut.length > 0 && (
              <p className="muted">
                {type!.name} has no {leftOut.join(" and no ")} in Jira, so yours will not be sent.
              </p>
            )}
            {refilled.length > 0 && (
              <p className="muted">
                Jira has a default value for {refilled.map(({ name }) => name).join(" and ")} and
                may fill it in again.
              </p>
            )}
            {project && type && unsupported.length > 0 && (
              <p className="note">
                <span>
                  {type.name} also needs {unsupported.join(" and ")}, which Fettle cannot fill in.
                  Create it in Jira or choose another type.
                </span>
                <button
                  type="button"
                  onClick={() => shell.tell(openProjectInJira(account, project.id))}
                >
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
            <Problem text={otherProblems(problems, others)} />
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
              <button
                type="button"
                className="main"
                onClick={() => onSent(newIssue.look(), sentText())}
              >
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
                : {
                    project,
                    parent: null,
                    release: null,
                    priority: null,
                    assignee: null,
                    // Another project can have other defaults.
                    emptied: [],
                    fields: draft.fields.filter(({ type }) => !OF_PROJECT.includes(type)),
                  },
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
      {otherProps && picker?.what === "more" && (
        <MoreFieldsPicker
          {...otherProps}
          fields={optional}
          onLongText={({ id }) => {
            setOpened([...opened, id]);
            setAsked(id);
            setPicker(undefined);
          }}
        />
      )}
      {otherProps && typeof picker?.what === "object" && (
        <OtherFieldPicker {...otherProps} field={picker.what} />
      )}
      {pickerProps && draft && project && type && picker.what === "parent" && (
        <ParentChoices
          label="Parent"
          search={(query) => {
            const preferred = parentTypes(types.value!, type).map(({ id }) => id);
            return parentsInProject(account, project.id, preferred, query);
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

const toProject = ({ id, key, name }: ProjectChoice) => ({ id, key, name });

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
const otherProblems = (problems: Record<string, string>, others: FormField[]) =>
  Object.entries(problems)
    .filter(
      ([field]) =>
        field !== "summary" &&
        field !== "description" &&
        !(field in NAMES) &&
        !others.some(({ id }) => id === field),
    )
    .map(([, reason]) => reason)
    .join(" ") || undefined;
