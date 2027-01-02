import { use, useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import {
  openIssue,
  readIssue,
  type Creation,
  type Issue,
  type ProjectChoice,
  type Release,
} from "../backend";
import { waitingPictures } from "../editor/pictures";
import { UploadsContext } from "../issue/uploads";
import { ACTIONS, actionKey, useActions } from "../shared/actions";
import { DraftsContext } from "../shared/drafts";
import type { AdfNode } from "../shared/RichText";
import { useAccount } from "../shared/saved";
import { addPictures } from "./addPictures";
import { CreateDialog } from "./CreateDialog";
import { NewIssueContext } from "./newIssue";

/** How the user has opened the dialog. */
export interface Start {
  /** For a subtask. */
  parent?: Issue;
}

interface Props {
  /** Missing while the dialog is closed. */
  start: Start | undefined;
  /** Those the user has chosen. */
  projects: ProjectChoice[];
  /** The project on the screen. */
  current: ProjectChoice | undefined;
  /** The release on the screen. */
  release: Release | undefined;
  onClose: () => void;
}

/**
 * The dialog for a new issue. This part is always on the screen, because the answer of Jira can
 * arrive after the user has closed the dialog.
 */
export function Create({ start, projects, current, release, onClose }: Props) {
  const newIssue = use(NewIssueContext);
  const account = useAccount();
  const drafts = use(DraftsContext);
  const uploads = use(UploadsContext);
  const { shell } = useActions();
  const isOpen = useRef(false);
  useLayoutEffect(() => {
    isOpen.current = start !== undefined;
  }, [start]);
  useEffect(() => {
    void newIssue.load();
  }, [newIssue]);

  const tell = (text: string) => shell.tell(Promise.resolve(), text);
  const fail = (reason: string) => shell.tell(Promise.reject(reason));

  async function follow(work: Promise<Creation | undefined>, description: AdfNode | null) {
    const creation = await work;
    if (creation?.result !== "created") {
      if (!isOpen.current) {
        tell(`The new issue needs your attention. Press ${actionKey(ACTIONS.create)} to see why.`);
      }
      return;
    }
    const { key } = creation;
    const hasPictures = waitingPictures(description).length > 0;
    // The pictures are only here, so it is worth another try.
    const id = creation.id ?? (hasPictures ? await openIssue(key).catch(() => null) : null);
    const isNeeded = isOpen.current || hasPictures;
    const issue = id && isNeeded ? await readIssue(id).catch(() => null) : null;
    const finish =
      // The project can have customers after all when the form was not there to say so.
      issue?.hasCustomers === false && hasPictures
        ? await addPictures(
            { account, drafts, uploads },
            issue,
            description!,
            // `finish` forgets them.
            new Map(newIssue.pictures),
          )
        : undefined;
    // The user may have closed the dialog and gone on to something else.
    const wasOpen = isOpen.current;
    flushSync(() => {
      newIssue.finish();
      onClose();
    });
    if (wasOpen && issue) shell.open(issue, true);
    if (hasPictures && !finish) {
      fail(`Created ${key}, but without its pictures. Add them on its page.`);
      return;
    }
    tell(id ? `Created ${key}` : `Created ${key}. Fettle could not load it yet.`);
    if (finish && !(await finish())) {
      fail(`${key} has no pictures in its description yet. Open it and continue with the text.`);
    }
  }

  return (
    start && (
      <CreateDialog
        start={start}
        projects={projects}
        current={current}
        release={release}
        onSent={follow}
        onClose={onClose}
      />
    )
  );
}
