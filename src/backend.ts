// The only file that talks to Rust. See `src-tauri/src/lib.rs` for the other side.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AdfNode } from "./RichText";

export type StatusCategory = "toDo" | "inProgress" | "done";

export interface Issue {
  id: string;
  key: string;
  summary: string;
  /** The name in the user's language. Use `statusCategory` for decisions. */
  status: string;
  statusCategory: StatusCategory;
  priority: string | null;
  assignee: string | null;
  updated: string;
  isMine: boolean;
  /** Part of a running sprint that also contains an issue of the user. */
  inSprint: boolean;
}

export interface IssueDetails extends Issue {
  description: AdfNode | null;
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

export const syncStatus = () => invoke<SyncStatus>("sync_status");

/** Calls `handle` after every sync. Resolves to a function that stops it. */
export const onSync = (handle: (event: SyncEvent) => void) =>
  listen<SyncEvent>("sync", ({ payload }) => handle(payload));
