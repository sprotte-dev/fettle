import { useState } from "react";
import type { Issue, ListId, ProjectChoice, SyncStatus } from "../backend";
import { useList } from "../lists/useList";
import { ProjectPicker } from "./ProjectPicker";
import "./FirstProjects.css";

const MINE: ListId = { kind: "mine" };

interface Props {
  projects: ProjectChoice[] | undefined;
  sync: SyncStatus | undefined;
  onClose: () => void;
}

/** The first step after the login. The sidebar behind it already shows what the user chooses. */
export function FirstProjects(props: Props) {
  const { projects = [], sync } = props;
  const { value: mine } = useList(MINE);
  /** Counted only once, so that no project moves while the user is choosing. */
  const [counts, setCounts] = useState<Map<string, number>>();
  if (!counts && projects.length > 0 && mine && (mine.state.synced || sync?.error)) {
    setCounts(countByProject(mine.issues));
  }
  const hasChosen = projects.some(({ isChosen }) => isChosen);
  return (
    <ProjectPicker
      {...props}
      projects={counts ? projects : []}
      mine={counts}
      label="Choose your projects"
      placeholder="Find a project"
      header={
        <header className="first-projects">
          <h1>Choose your projects</h1>
          <p>They appear in the sidebar, and each can be a list or a board.</p>
        </header>
      }
      footer={
        <div className="buttons first-projects">
          <button type="button" className="primary" onClick={props.onClose}>
            {hasChosen ? "Done" : "Skip"}
          </button>
        </div>
      }
    />
  );
}

function countByProject(issues: Issue[]) {
  const counts = new Map<string, number>();
  for (const { project } of issues) {
    if (project) counts.set(project.id, (counts.get(project.id) ?? 0) + 1);
  }
  return counts;
}
