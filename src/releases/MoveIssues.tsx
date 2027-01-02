import { useState } from "react";
import { formsOf, type Issue, type ProjectChoice, type Release } from "../backend";
import { Picker } from "../shared/Picker";
import { useChoices, useChoosing } from "../shared/pickers";
import type { Anchor } from "../shared/Popover";
import { saveEdits, useAccount } from "../shared/saved";
import { issuesText, keysText } from "../shared/text";
import { FIX_VERSIONS, fixVersionsEdit } from "./fixVersions";
import { inOrder, STATUS_NAMES } from "./release";

interface Props {
  release: Release;
  issues: Issue[];
  /** How many of the selected issues are not in the release. */
  others: number;
  expectActive?: (ids: string[]) => void;
  /** As it is now. Missing when Fettle does not have it any more. */
  project: ProjectChoice | undefined;
  anchor?: Anchor;
  onDone: (text: string) => void;
  onClose: () => void;
}

/** Takes the issues out of this release and puts them into another one. Their other ones stay. */
export function MoveIssues({ release, issues, others, expectActive, project, ...props }: Props) {
  const account = useAccount();
  const { error, isBusy, run, clearError } = useChoosing(props.onClose);
  const [locked, setLocked] = useState<Issue[]>([]);
  const movable = issues.filter((issue) => !locked.includes(issue));
  const loaded = useChoices(async () => {
    // What is not known yet does not stop anybody. Jira says so if it cannot change.
    const lockedIds = (
      await formsOf(
        account,
        issues.map(({ id }) => id),
      )
    ).flatMap(({ issueIds, fields }) =>
      fields?.every(({ id, type }) => id !== FIX_VERSIONS || type !== "versions") ? issueIds : [],
    );
    setLocked(issues.filter(({ id }) => lockedIds.includes(id)));
    if (lockedIds.length === issues.length) {
      throw "Jira does not let you change the fix versions of these issues.";
    }
    const releases = project?.releases ?? [];
    return (["unreleased", "released"] as const).flatMap((status) =>
      inOrder(releases, status)
        .filter(({ id }) => id !== release.id)
        .map(({ id, name }) => ({
          id,
          label: name,
          section: STATUS_NAMES[status],
          value: { id, name },
        })),
    );
  });
  const note = [
    others > 0 && `${others} selected ${others === 1 ? "issue is" : "issues are"} not in it.`,
    locked.length > 0 && `Fix versions cannot change in ${keysText(locked.map(({ key }) => key))}.`,
  ];

  return (
    <Picker
      label={`Move ${movable.length === 1 ? movable[0].key : issuesText(movable.length)} from ${release.name}`}
      placeholder={`Move ${issuesText(movable.length)} to`}
      anchor={props.anchor}
      choices={loaded.choices}
      error={loaded.error ?? error}
      note={note.filter(Boolean).join(" ")}
      empty="This project has no other release"
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(target) =>
        run(async () => {
          const edit = await fixVersionsEdit(account, [target], [release]);
          expectActive?.(movable.map(({ id }) => id));
          await saveEdits(
            account,
            movable.map(({ id }) => ({ id, edit })),
          );
          props.onDone(`Moved ${issuesText(movable.length)} to ${target.name}`);
        })
      }
      onClose={props.onClose}
    />
  );
}
