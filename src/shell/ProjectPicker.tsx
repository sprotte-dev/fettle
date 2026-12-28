import { useMemo, useState } from "react";
import { chooseProject, type ProjectChoice, type SyncStatus } from "../backend";
import { Picker } from "../shared/Picker";

interface Props {
  /** Every project of the site. Missing while they are read. */
  projects: ProjectChoice[] | undefined;
  sync: SyncStatus | undefined;
  onClose: () => void;
}

/** Decides which projects Fettle shows. Stays open, so that several can be chosen. */
export function ProjectPicker({ projects, sync, onClose }: Props) {
  const [error, setError] = useState<string>();
  /** Chosen projects come first, but none moves while the user is choosing. */
  const [first] = useState(
    () => new Set(projects?.filter(({ isChosen }) => isChosen).map(({ id }) => id)),
  );
  const choices = useMemo(
    () =>
      projects
        ?.map((project) => ({
          id: project.id,
          label: project.name,
          hint: project.key,
          isChosen: project.isChosen,
          value: project,
        }))
        .sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id))),
    [projects, first],
  );
  return (
    <Picker
      label="Choose projects"
      choices={choices}
      error={error}
      empty={sync?.error ?? "The projects of your site are still loading"}
      onChoose={({ id, isChosen }) =>
        chooseProject(id, !isChosen).catch((error) => setError(String(error)))
      }
      onClose={onClose}
    />
  );
}
