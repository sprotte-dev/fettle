// The only file that talks to Rust. See `src-tauri/src/lib.rs` for the other side.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AdfNode } from "./RichText";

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

export interface Issue {
  id: string;
  key: string;
  summary: string;
  status: Status;
  priority: string | null;
  assignee: Person | null;
  updated: string;
  isMine: boolean;
  /** Part of a running sprint that also contains an issue of the user. */
  inSprint: boolean;
}

export interface IssueDetails extends Issue {
  description: AdfNode | null;
  /** The status changes Jira allows. */
  transitions: Transition[];
  /** The latest comments, oldest first. */
  comments: Comment[];
  /** The number of all comments, including those that are not in `comments`. */
  commentCount: number;
}

export interface Transition {
  to: Status;
  /** Jira asks for more information first, which only works in the browser. */
  needsInput: boolean;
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
  | { field: "status"; value: Status }
  | { field: "assignee"; value: Person | null }
  | { field: "comment"; value: string };

export interface RejectedChange {
  id: number;
  issueKey: string;
  edit: Edit;
  reason: string;
  /** Someone else changed the same field, so trying again would replace their change. */
  isConflict: boolean;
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
  /** Whether the issues have to be loaded again. */
  changed: boolean;
}

/** All saved issues, most recently updated first. */
export const listIssues = () => invoke<Issue[]>("list_issues");

/** `null` when the issue is no longer saved. */
export const readIssue = (id: string) =>
  invoke<IssueDetails | null>("read_issue", { id });

export const searchIssues = (query: string) =>
  invoke<Issue[]>("search_issues", { query });

/** Everyone who can be assigned to the issue, the user first. */
export const assignablePeople = (id: string) =>
  invoke<[Person, ...Person[]]>("assignable_people", { id });

/** Opens the page of the issue in the browser. */
export const openInJira = async (id: string) =>
  openUrl(await invoke<string>("issue_url", { id }));

export const listChanges = () => invoke<Changes>("list_changes");

/** Saves the edit at once. It reaches Jira in the background. */
export const changeIssue = (id: string, edit: Edit) =>
  invoke<void>("change_issue", { id, edit });

/** Tries a rejected change again, on top of what Jira has now. */
export const retryChange = (id: number) => invoke<void>("retry_change", { id });

/** Forgets a rejected change. */
export const discardChange = (id: number) => invoke<void>("discard_change", { id });

export const syncStatus = () => invoke<SyncStatus>("sync_status");

/** Calls `handle` after every sync. Resolves to a function that stops it. */
export const onSync = (handle: (event: SyncEvent) => void) =>
  listen<SyncEvent>("sync", ({ payload }) => handle(payload));
