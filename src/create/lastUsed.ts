import type { NewIssue } from "../backend";

const KEY = "create";

/** The project and the name of the type of the last issue the user has created. */
export function lastUsed(): { projectId?: string; type?: string } {
  return JSON.parse(localStorage.getItem(KEY) ?? "{}");
}

export const remember = ({ project, kind }: NewIssue) =>
  localStorage.setItem(KEY, JSON.stringify({ projectId: project.id, type: kind.name }));
