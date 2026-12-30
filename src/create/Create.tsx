import { use, useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { readIssue, type Creation, type Issue, type ProjectChoice, type Release } from "../backend";
import { ACTIONS, actionKey, useActions } from "../shared/actions";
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
  const { shell } = useActions();
  const isOpen = useRef(false);
  useLayoutEffect(() => {
    isOpen.current = start !== undefined;
  }, [start]);
  useEffect(() => {
    void newIssue.load();
  }, [newIssue]);

  const tell = (text: string) => shell.tell(Promise.resolve(), text);

  async function follow(work: Promise<Creation | undefined>) {
    const creation = await work;
    if (creation?.result !== "created") {
      if (!isOpen.current) {
        tell(`The new issue needs your attention. Press ${actionKey(ACTIONS.create)} to see why.`);
      }
      return;
    }
    const { key, id } = creation;
    const issue = id && isOpen.current ? await readIssue(id).catch(() => null) : null;
    // The user may have closed the dialog and gone on to something else.
    const wasOpen = isOpen.current;
    flushSync(() => {
      newIssue.finish();
      onClose();
    });
    if (wasOpen && issue) shell.open(issue, true);
    tell(id ? `Created ${key}` : `Created ${key}. Fettle could not load it yet.`);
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
