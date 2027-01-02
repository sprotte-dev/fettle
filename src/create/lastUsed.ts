import type { NewIssue } from "../backend";
import { parseSaved } from "../shared/parseSaved";
import type { Memory } from "../shared/saved";

const KEY = "create";

interface LastUsed {
  projectId?: string;
  type?: string;
}

/** The project and the name of the type of the last issue the user has created. */
export const lastUsed = (memory: Memory) =>
  parseSaved<LastUsed>(memory.stored(KEY), () => true) ?? {};

export const remember = (memory: Memory, { project, kind }: NewIssue) =>
  memory.store(KEY, JSON.stringify({ projectId: project.id, type: kind.name }));
