import type { NewIssue } from "../backend";
import { parseSaved } from "../shared/parseSaved";

const KEY = "create";

interface LastUsed {
  projectId?: string;
  type?: string;
}

/** The project and the name of the type of the last issue the user has created. */
export const lastUsed = () =>
  parseSaved<LastUsed>(localStorage.getItem(KEY), (saved) => saved !== null) ?? {};

export const remember = ({ project, kind }: NewIssue) =>
  localStorage.setItem(KEY, JSON.stringify({ projectId: project.id, type: kind.name }));
