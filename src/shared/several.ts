// What all pickers for several issues need, see `severalPickers.tsx`.
import { loadIssue, readIssueRows, type Issue, type IssueEdit } from "../backend";
import type { Ticked } from "./actions";
import type { Anchor } from "./Popover";
import { saveEdits, useAccount } from "./saved";
import { keysText } from "./text";

export interface SeveralProps {
  /** As they were selected when the picker opened. */
  ticked: Ticked;
  anchor?: Anchor;
  onClose: () => void;
}

/** Jira can lock any of them, and a locked one does not say what the others allow. */
const MOST_ATTEMPTS = 3;

export const idsOf = (issues: Issue[]) => issues.map(({ id }) => id);

export const keysOf = (issues: { key: string }[]) => keysText(issues.map(({ key }) => key));

/** For where the user has to see each of them. */
export const allKeysOf = (issues: { key: string }[]) => issues.map(({ key }) => key).join(", ");

export const sentences = (...parts: (string | false | undefined)[]) =>
  parts.filter(Boolean).join(" ") || undefined;

export const goneText = (gone: Issue[]) =>
  gone.length > 0 && `Not saved any more: ${keysOf(gone)}.`;
export const notLoadedText = (issues: Issue[], namesOf = keysOf) =>
  issues.length > 0 && `Not loaded yet: ${namesOf(issues)}.`;

/** What the list shows can be older, and then a change would look like one against someone else's. */
export async function readRows(account: string, { issues }: Ticked, fieldId?: string) {
  const rows = new Map(
    (await readIssueRows(account, idsOf(issues), fieldId)).map((issue) => [issue.id, issue]),
  );
  return {
    rows: issues.flatMap(({ id }) => rows.get(id) ?? []),
    gone: issues.filter(({ id }) => !rows.has(id)),
  };
}

/**
 * Loads one issue of every group of which `unknownIn` says that something is missing, and then reads
 * again. `reason` says why Jira could not be asked.
 */
export async function loadSamples<T>(
  account: string,
  read: () => Promise<T>,
  unknownIn: (found: T) => string[][],
) {
  const asked = new Set<string>();
  let found = await read();
  let reason: string | undefined;
  for (let attempt = 0; attempt < MOST_ATTEMPTS && reason === undefined; attempt++) {
    const samples = unknownIn(found).flatMap((ids) => ids.find((id) => !asked.has(id)) ?? []);
    if (samples.length === 0) break;
    for (const id of samples) asked.add(id);
    const loading = await Promise.allSettled(samples.map((id) => loadIssue(account, id)));
    const failed = loading.find((result) => result.status === "rejected");
    reason = failed && String(failed.reason);
    found = await read();
  }
  return { found, reason };
}

export const projectOf = ({ key }: { key: string }) => key.slice(0, key.lastIndexOf("-"));

/** Tells things with the same name apart. */
export const projectsText = (issues: { key: string }[]) =>
  [...new Set(issues.map(projectOf))].join(", ");

const oneOfEach = (issues: Issue[], groupOf: (issue: Issue) => string) => [
  ...new Map(issues.map((issue) => [groupOf(issue), issue])).values(),
];

/** People, versions and components belong to a project, so one issue can ask for all others in it. */
export const onePerProject = (issues: Issue[]) => oneOfEach(issues, projectOf);

export const typeOf = (issue: Issue) => `${projectOf(issue)} ${issue.kind?.id}`;

/** What a field offers can also depend on the type. */
export const onePerType = (issues: Issue[]) => oneOfEach(issues, typeOf);

/** What is in all of the lists. The ID decides: names can be the same by accident. */
export function inAll<T extends { id: string }>([first = [], ...others]: T[][]) {
  return first.filter(({ id }) => others.every((list) => list.some((other) => other.id === id)));
}

export function useSaveAll({ expectActive }: Ticked) {
  const account = useAccount();
  return async (edits: IssueEdit[]) => {
    expectActive(edits.map(({ id }) => id));
    await saveEdits(account, edits);
  };
}
