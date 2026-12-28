// The only file that talks to Rust. See `src-tauri/src/commands.rs` for the other side.
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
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
  /** The number of all comments, including those that are not in `comments`. See `allComments`. */
  commentCount: number;
  /** `null` when it is not loaded, which is not the same as empty. `loadIssue` loads it. */
  content: Content | null;
}

/** Everything on the page of an issue that is not text. */
export interface Content {
  attachments: Attachment[];
  links: Link[];
  subtasks: LinkedIssue[];
}

export interface Attachment {
  id: string;
  name: string;
  /** In bytes. */
  size: number;
  author: string | null;
  created: string;
  /** Whether the window can show it, see `imageUrl`. */
  isImage: boolean;
  /** How texts refer to it. `null` until Fettle has found out. */
  mediaId: string | null;
}

export interface Link {
  id: string;
  /** What this issue does to the other one, such as "is blocked by". */
  relation: string;
  issue: LinkedIssue;
}

export type LinkedIssue = Pick<Issue, "id" | "key" | "summary" | "status">;

/** A way to link two issues. */
export interface LinkType {
  id: string;
  /** What the first issue does to the second one, such as "blocks". */
  outward: string;
  /** The other way round, such as "is blocked by". */
  inward: string;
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

/** All comments, oldest first. Needs a connection. */
export const allComments = (id: string) => invoke<Comment[]>("all_comments", { id });

/** An image of the issue: an attachment, or a file in a text. */
export type ImageSource = { attachment: string; small?: "" } | { media: string; name: string };

/**
 * The address of an image, which only works in an `img`. It fails when the image is not there or
 * when it is not certain which one is meant.
 */
export const imageUrl = (issueId: string, image: ImageSource) =>
  `${convertFileSrc("", "fettle-file")}?${new URLSearchParams({ issue: issueId, ...image })}`;

/**
 * Opens a file with its default app. Resolves to `false` when it could be a program, which is only
 * shown in the Finder.
 */
export const openAttachment = (issueId: string, id: string) =>
  invoke<boolean>("open_attachment", { issueId, id });

/** Saves a file in the Downloads folder. */
export const saveAttachment = (issueId: string, id: string) =>
  invoke<string>("save_attachment", { issueId, id });

/** Large files go to Rust in parts, so that they never have to fit into memory. */
const UPLOAD_PART = 4 * 1024 * 1024;

/** Attaches a file. `onProgress` receives how much of it is sent, from 0 to 1. */
export async function uploadFile(
  issueId: string,
  file: File,
  name: string,
  onProgress: (share: number) => void,
) {
  const id = await invoke<number>("begin_upload", { issueId, name, mimeType: file.type });
  for (let start = 0; start < file.size; start += UPLOAD_PART) {
    const part = await file.slice(start, start + UPLOAD_PART).arrayBuffer();
    await invoke("add_to_upload", part, { headers: { "fettle-upload": String(id) } });
  }
  const progress = new Channel<number>((sent) => onProgress(sent / (file.size || 1)));
  await invoke("finish_upload", { id, onProgress: progress });
}

/** Every way to link two issues on this site. Needs a connection. */
export const linkTypes = () => invoke<LinkType[]>("link_types");

/** `from` does to `to` what the type calls `outward`. Needs a connection. */
export const addLink = (typeId: string, from: string, to: string) =>
  invoke<void>("add_link", { typeId, from, to });

export const removeLink = (issueId: string, { id, issue }: Link) =>
  invoke<void>("remove_link", { issueId, otherId: issue.id, linkId: id });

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

export const syncStatus = () => invoke<SyncStatus>("sync_status");

/** Calls `handle` after every sync. Resolves to a function that stops it. */
export const onSync = (handle: (event: SyncEvent) => void) =>
  listen<SyncEvent>("sync", ({ payload }) => handle(payload));

/** The window closes once `handle` is done, so it must not fail. Resolves to a function that stops it. */
export const onClose = (handle: () => Promise<void>) => getCurrentWindow().onCloseRequested(handle);
