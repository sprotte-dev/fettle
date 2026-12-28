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
  /** Whether customers can read comments, see `Audience`. `null` when Fettle does not know. */
  hasCustomers: boolean | null;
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
  /** Only the team can read it, and not the customers of the service project. */
  isInternal: boolean;
}

/** Who can read a comment in a service project. */
export type Audience = "team" | "customers";

export interface NewComment {
  body: AdfNode;
  /** When it is missing and there are customers, only the team can read the comment. */
  audience?: Audience;
}

export type Edit =
  | { field: "status"; value: Status & { resolution?: Resolution } }
  | { field: "assignee"; value: Person | null }
  | { field: "comment"; value: NewComment }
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
  /** Without formatting. */
  text: string;
  /** The text of a description or comment. Missing when an older version of Fettle has saved it. */
  document?: AdfNode | null;
  /** Only for a comment in a service project. */
  audience?: Audience;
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

/** Asks Jira for people who can see the issue. Needs a connection. */
export const findPeople = (id: string, query: string) =>
  invoke<Person[]>("find_people", { id, query });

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

export const syncStatus = () => invoke<SyncStatus>("sync_status");

/** Calls `handle` after every sync. Resolves to a function that stops it. */
export const onSync = (handle: (event: SyncEvent) => void) =>
  listen<SyncEvent>("sync", ({ payload }) => handle(payload));

/** The window closes once `handle` is done, so it must not fail. Resolves to a function that stops it. */
export const onClose = (handle: () => Promise<void>) => getCurrentWindow().onCloseRequested(handle);
