// The only file that talks to Rust. See `src-tauri/src/commands.rs` for the other side.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AdfNode } from "./shared/RichText";

export type StatusCategory = "toDo" | "inProgress" | "done";

export interface Status {
  id: string;
  /** The name in the user's language. Use `category` for decisions. */
  name: string;
  category: StatusCategory;
}

export interface Person {
  id: string;
  name: string;
}

export interface Priority {
  id: string;
  name: string;
}

/** The type of an issue, such as bug or story. */
export interface Kind {
  id: string;
  name: string;
  isSubtask: boolean;
}

export interface Parent {
  id: string;
  key: string;
  summary: string;
}

export interface Project {
  id: string;
  key: string;
  name: string;
}

/** Why an issue is finished, such as "Fixed" or "Won't do". */
export interface Resolution {
  id: string;
  name: string;
}

export interface Issue {
  id: string;
  key: string;
  summary: string;
  status: Status;
  priority: Priority | null;
  assignee: Person | null;
  updated: string;
  isMine: boolean;
  kind: Kind | null;
  labels: string[];
  parent: Parent | null;
  /** A day like "2027-01-31". */
  due: string | null;
  reporter: Person | null;
  created: string | null;
  project: Project | null;
  /**
   * Whether the priority and everything from `kind` on are known. Issues saved by an older version
   * of Fettle get them with the next sync. Until then, these fields cannot be edited.
   */
  isComplete: boolean;
}

export interface IssueDetails extends Issue {
  /**
   * The `updated` time of the version that the description and comments belong to. `null` when they
   * are not loaded, which is not the same as empty. Unless it equals `updated`, they are outdated
   * and must not be edited. `loadIssue` loads them.
   */
  detailsFrom: string | null;
  description: AdfNode | null;
  /** The status changes Jira allows. `null` when they are not loaded, see `loadIssue`. */
  transitions: Transition[] | null;
  /** The latest comments, oldest first. */
  comments: Comment[];
  /** The number of all comments, including those that are not in `comments`. */
  commentCount: number;
}

export interface Transition {
  to: Status;
  /** Jira requires more than a resolution, which only works in the browser. */
  needsInput: boolean;
  /** Jira requires one of these to be sent along. Empty when it does not ask for a resolution. */
  resolutions: Resolution[];
  /**
   * Jira shows a form whose fields are not known yet. `loadIssue` finds out, after that
   * `needsInput` and `resolutions` can be trusted.
   */
  hasUnknownForm: boolean;
}

export interface Comment {
  id: string;
  author: string | null;
  created: string;
  body: AdfNode;
  /** Jira does not have it yet. */
  isWaiting: boolean;
}

export type Edit =
  | { field: "status"; value: Status & { resolution?: Resolution } }
  | { field: "assignee"; value: Person | null }
  | { field: "comment"; value: string }
  | { field: "summary"; value: string }
  | { field: "description"; value: AdfNode | null }
  | { field: "priority"; value: Priority | null }
  /** Only what the user has changed, so that labels added by others stay. */
  | { field: "labels"; value: { added: string[]; removed: string[] } }
  | { field: "due"; value: string | null }
  | { field: "parent"; value: Parent | null };

/** The fields that take a while to write. */
export type DraftField = "summary" | "description" | "comment";

/** A text the user has not finished yet. */
export interface Draft {
  text: string;
  /** What the field contained when the user began to write. `null` for a comment. */
  before: Edit | null;
}

/** A list of issues that Fettle keeps up to date. */
export type ListId =
  /** Assigned to the user. */
  | { kind: "mine" }
  /** Every running sprint that contains an issue of the user. */
  | { kind: "sprint" }
  /** Opened lately through the search, a key or a link. */
  | { kind: "recent" }
  | { kind: "project"; id: string }
  | { kind: "board"; id: string };

export interface ListState {
  /** The last time the whole list was compared with Jira. */
  synced: string | null;
  isLoading: boolean;
  /** Why the list could not be loaded. The saved issues are still there. */
  error: string | null;
  /** Jira has more issues than Fettle loads. */
  isShortened: boolean;
}

export interface IssueList {
  issues: Issue[];
  state: ListState;
}

export interface ProjectChoice extends Project {
  /** Whether the user wants to see it in Fettle. */
  isChosen: boolean;
  boards: Board[];
}

export interface Board {
  id: string;
  name: string;
  projectId: string;
  kind: "scrum" | "kanban";
  /** From left to right. `null` until the board is opened for the first time. */
  columns: Column[] | null;
  /** The running sprints of a Scrum board. */
  sprints: Sprint[];
}

export interface Column {
  name: string;
  /** Can be empty, and can be several. */
  statusIds: string[];
}

export interface Sprint {
  id: string;
  name: string;
  /** Which issues of the board belong to it. */
  issueIds: string[];
}

export interface RejectedChange {
  id: number;
  issueId: string;
  issueKey: string;
  edit: Edit;
  /** What the field contained when the user changed it. `null` for comments and labels. */
  before: Edit | null;
  reason: string;
  /** Someone else changed the same field, so trying again would replace their change. */
  isConflict: boolean;
  /** Jira only accepts this status together with a resolution, see `Transition`. */
  needsResolution: boolean;
}

export interface Changes {
  /** The number of changes that still have to be sent. */
  waiting: number;
  rejected: RejectedChange[];
}

/** A type of issue that the user can create in a project. */
export interface CreateType extends Kind {
  /**
   * An issue belongs below one of the next higher level: subtasks have -1, stories and tasks 0,
   * epics 1. `null` when Jira does not tell.
   */
  level: number | null;
}

/** The fields of a new issue that Fettle can fill in. */
export type CreateField = "summary" | "description" | "assignee" | "priority" | "labels" | "parent";

/** What Jira asks for when the user creates an issue of a certain type in a project. */
export interface CreateForm {
  fields: CreateField[];
  /** Those of `fields` that Jira requires and does not fill in itself. */
  required: CreateField[];
  /** The priorities of this project. Empty when Jira does not list them. */
  priorities: Priority[];
  /** The names of required fields that Fettle cannot fill in. */
  unsupported: string[];
  /** Has to be sent along with the issue. */
  needsReporter: boolean;
}

/** Leave out what is not on the form. */
export interface NewIssue {
  project: Project;
  kind: Kind;
  summary: string;
  description: AdfNode | null;
  assignee: Person | null;
  priority: Priority | null;
  labels: string[];
  parent: Parent | null;
  needsReporter: boolean;
}

/** What became of a new issue. */
export type Creation =
  /** Without an ID, Fettle could not load it yet. */
  | { result: "created"; key: string; id: string | null }
  /** `fields` has the reasons for single fields, by their name in Jira. `reason` can be empty. */
  | { result: "refused"; reason: string; fields: Record<string, string> }
  /** The response got lost, so Jira may have the issue. */
  | { result: "unknown"; reason: string };

export interface SyncStatus {
  lastSync: string | null;
  /** Why the latest sync failed. */
  error: string | null;
}

export interface SyncEvent {
  status: SyncStatus;
  /** What is different in the database now. Both are empty when nothing is. */
  changed: {
    /** The IDs of issues that are new, different, or no longer saved. */
    issues: string[];
    /** Lists with other issues, another state, or one of the changed issues. */
    lists: ListId[];
    /** Whether the projects or boards to choose from are different. */
    projects: boolean;
  };
}

/** A board keeps the order of Jira, the others start with the issue opened or updated last. */
export const readList = (list: ListId) => invoke<IssueList>("read_list", { list });

/** The state of every list that Fettle knows, without its issues. */
export const listStates = () => invoke<[ListId, ListState][]>("list_states");

/** Tells the sync which list the user is looking at, so that it comes first. */
export const showList = (list: ListId) => invoke<void>("show_list", { list });

/** All projects of the site with their boards, by name. */
export const listProjects = () => invoke<ProjectChoice[]>("list_projects");

export const chooseProject = (id: string, isChosen: boolean) =>
  invoke<void>("choose_project", { id, isChosen });

/** `null` when the board is not known any more. */
export const readBoard = (id: string) => invoke<Board | null>("read_board", { id });

/** Searches all of Jira. Needs a connection. */
export const findInJira = (query: string) => invoke<Issue[]>("find_in_jira", { query });

/** Finds an issue by its key or a link to it, saves it and returns its ID. */
export const openIssue = (keyOrLink: string) => invoke<string>("open_issue", { keyOrLink });

/** `null` when the issue is no longer saved. */
export const readIssue = (id: string) =>
  invoke<IssueDetails | null>("read_issue", { id });

/** Loads what is missing or outdated from Jira. `readIssue` has it afterwards. */
export const loadIssue = (id: string) => invoke<void>("load_issue", { id });

/**
 * Notes that the user has opened the issue. It stays saved then, even when it leaves every list,
 * until 50 others have been opened.
 */
export const keepIssue = (id: string) => invoke<void>("keep_issue", { id });

export const searchIssues = (query: string) =>
  invoke<Issue[]>("search_issues", { query });

/** Everyone who can be assigned to the issue, the user first. */
export const assignablePeople = (id: string) =>
  invoke<[Person, ...Person[]]>("assignable_people", { id });

/** Every priority of the site, the highest first. */
export const listPriorities = () => invoke<Priority[]>("list_priorities");

/** Every label of the site. */
export const listLabels = () => invoke<string[]>("list_labels");

/**
 * Saved issues that can be the parent of this one, the latest first and at most 100. Jira can still
 * refuse one, because every project has its own rules.
 */
export const possibleParents = (id: string, query: string) =>
  invoke<Issue[]>("possible_parents", { id, query });

/** The page of the issue in the browser. */
export const issueUrl = (id: string) => invoke<string>("issue_url", { id });

export const openInJira = async (id: string) => openUrl(await issueUrl(id));

export const listChanges = () => invoke<Changes>("list_changes");

/**
 * Saves the edit at once. It reaches Jira in the background. `before` is what the field contained
 * when the user began to edit it, for fields that take a while.
 */
export const changeIssue = (id: string, edit: Edit, before?: Edit) =>
  invoke<void>("change_issue", { id, edit, before });

export const readDraft = (id: string, field: DraftField) =>
  invoke<Draft | null>("read_draft", { id, field });

/** Keeps an unfinished text, also after a restart. `null` removes it. */
export const saveDraft = (id: string, field: DraftField, draft: Draft | null) =>
  invoke<void>("save_draft", { id, field, draft });

/** Tries a rejected change again, on top of what Jira has now. */
export const retryChange = (id: number) => invoke<void>("retry_change", { id });

/** Forgets a rejected change. */
export const discardChange = (id: number) => invoke<void>("discard_change", { id });

/**
 * The new issue that the window has saved last, and whether one was sent without learning what
 * became of it.
 */
export const unfinishedIssue = () =>
  invoke<{ account: string; draft: unknown; attempt: unknown }>("unfinished_issue");

/** Keeps an unfinished new issue of this account, also after a restart. `null` removes it. */
export const saveNewIssue = (account: string, draft: unknown) =>
  invoke<void>("save_new_issue", { account, draft });

/** The types of a project as Fettle remembers them. `null` until they were loaded once. */
export const createTypes = (projectId: string) =>
  invoke<CreateType[] | null>("create_types", { projectId });

/** Asks Jira for the types and remembers them. */
export const loadCreateTypes = (projectId: string) =>
  invoke<CreateType[]>("load_create_types", { projectId });

/** Like `createTypes`, for what a type asks for. */
export const createForm = (projectId: string, typeId: string) =>
  invoke<CreateForm | null>("create_form", { projectId, typeId });

export const loadCreateForm = (projectId: string, typeId: string) =>
  invoke<CreateForm>("load_create_form", { projectId, typeId });

/** Everyone who can work on the project, the user first. */
export const peopleInProject = (project: Project) =>
  invoke<Person[]>("people_in_project", { project });

/**
 * Saved issues of the project that a new one can belong to, at most 100. Those of the preferred
 * types come first.
 */
export const parentsInProject = (projectId: string, preferred: string[], query: string) =>
  invoke<Issue[]>("parents_in_project", { projectId, preferred, query });

/**
 * Creates the issue in Jira. If this rejects, Jira does not have it. `isAgain` is for an issue that
 * Jira may have from the first time, so it is only sent if Jira still does not show it.
 */
export const createIssue = (account: string, issue: NewIssue, isAgain: boolean) =>
  invoke<Creation>("create_issue", { account, issue, isAgain });

/** Looks for an issue after a lost response. `null` when Jira does not show it (yet). */
export const findCreatedIssue = (account: string) =>
  invoke<Creation | null>("find_created_issue", { account });

/** Allows sending another issue, because the last one is created or given up. */
export const forgetAttempt = (account: string) => invoke<void>("forget_attempt", { account });

export const openProjectInJira = async (id: string) =>
  openUrl(await invoke<string>("project_url", { id }));

export const syncStatus = () => invoke<SyncStatus>("sync_status");

/** Calls `handle` after every sync. Resolves to a function that stops it. */
export const onSync = (handle: (event: SyncEvent) => void) =>
  listen<SyncEvent>("sync", ({ payload }) => handle(payload));

/** The window closes once `handle` is done, so it must not fail. Resolves to a function that stops it. */
export const onClose = (handle: () => Promise<void>) => getCurrentWindow().onCloseRequested(handle);
