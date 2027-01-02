import { useMemo, useState, type ReactNode } from "react";
import { chooseProject, type ProjectChoice, type SyncStatus } from "../backend";
import { Picker } from "../shared/Picker";
import { useAccount } from "../shared/saved";
import { useInitiallyChosen } from "./jira";

interface Props {
  /** Every project of the site. Missing while they are read. */
  projects: ProjectChoice[] | undefined;
  sync: SyncStatus | undefined;
  /** How many issues of each project are assigned to the user. The projects with most come first. */
  mine?: Map<string, number>;
  label?: string;
  placeholder?: string;
  header?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
}

/** Decides which projects Fettle shows. Stays open, so that several can be chosen. */
export function ProjectPicker({ projects, sync, mine, label, ...others }: Props) {
  const account = useAccount();
  const [error, setError] = useState<string>();
  const first = useInitiallyChosen(projects);
  const choices = useMemo(() => {
    const countOf = ({ id }: { id: string }) => mine?.get(id) ?? 0;
    return projects
      ?.map((project) => {
        const count = countOf(project);
        return {
          id: project.id,
          label: project.name,
          hint: project.key,
          remark: count > 0 ? `${count} assigned to you` : undefined,
          isChosen: project.isChosen,
          value: project,
        };
      })
      .sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)) || countOf(b) - countOf(a));
  }, [projects, first, mine]);
  return (
    <Picker
      {...others}
      label={label ?? "Choose projects"}
      choices={choices}
      onQuery={() => setError(undefined)}
      error={error}
      empty={sync?.error ?? "The projects of your site are still loading"}
      onChoose={({ id, isChosen }) =>
        chooseProject(account, id, !isChosen).catch((error) => setError(String(error)))
      }
    />
  );
}
