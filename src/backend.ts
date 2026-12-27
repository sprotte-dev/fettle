// The only file that talks to Rust. See `src-tauri/src/lib.rs` for the other side.
import { invoke } from "@tauri-apps/api/core";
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
  updated: string;
}

export interface IssueDetails extends Issue {
  description: AdfNode | null;
}

/** All saved issues, most recently updated first. */
export const listIssues = () => invoke<Issue[]>("list_issues");

/** `null` when the issue is no longer saved. */
export const readIssue = (id: string) =>
  invoke<IssueDetails | null>("read_issue", { id });

export const searchIssues = (query: string) =>
  invoke<Issue[]>("search_issues", { query });
