import { changeRelease, type Issue, type Release, type ReleaseChange } from "../backend";
import type { Shell } from "../shared/actions";
import type { Item } from "../shared/Menu";
import type { Anchor } from "../shared/Popover";

/** What needs a dialog. */
export type ReleaseTask =
  | { kind: "create"; projectId: string }
  | { kind: "addIssues"; release: Release; anchor?: Anchor }
  | {
      kind: "moveIssues";
      release: Release;
      issues: Issue[];
      /** How many of the selected issues are not in the release. */
      others: number;
      /** For selected issues, see `Ticked`. */
      expectActive?: (ids: string[]) => void;
      anchor?: Anchor;
    }
  | { kind: "edit"; release: Release }
  | { kind: "finish"; release: Release }
  | { kind: "delete"; release: Release };

/** What the user can do with a release, the next step of its life first. */
export function stepsFor(release: Release, account: string, shell: Shell): [Item, ...Item[]] {
  const { id, name } = release;
  const change = (change: ReleaseChange, done: string) => () =>
    shell.tell(changeRelease(account, id, change), `${name} ${done}`);
  const open = (kind: "edit" | "finish" | "delete") => () => shell.manageRelease({ kind, release });
  const remove = { name: "Delete", run: open("delete") };
  // Jira does not let anybody edit these.
  if (release.isArchived) {
    const unarchive = change({ isArchived: false }, "is not archived any more");
    return [{ name: "Unarchive", run: unarchive }, remove];
  }
  return [
    release.isReleased
      ? { name: "Unrelease", run: change({ isReleased: false }, "is unreleased again") }
      : { name: "Release", run: open("finish") },
    { name: "Edit", run: open("edit") },
    { name: "Archive", run: change({ isArchived: true }, "is archived now") },
    remove,
  ];
}
