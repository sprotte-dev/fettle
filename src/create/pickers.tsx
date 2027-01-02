// What the user can choose for a new issue. Nothing is sent, so every choice counts at once.
import {
  listPriorities,
  peopleInProject,
  type CreateType,
  type Person,
  type Priority,
  type Project,
  type ProjectChoice,
} from "../backend";
import { Picker } from "../shared/Picker";
import type { Anchor } from "../shared/Popover";
import { personChoice, useChoices } from "../shared/pickers";
import { useAccount } from "../shared/saved";

interface Props<T> {
  anchor: Anchor;
  onChoose: (value: T) => void;
  onClose: () => void;
}

/** Undoes a choice. */
const LEAVE_TO_JIRA = { id: "", label: "Leave it to Jira", value: null };

export function ProjectPicker({
  projects,
  ...props
}: Props<Project> & { projects: ProjectChoice[] }) {
  return (
    <Picker
      label="Project"
      choices={projects.map(({ id, key, name }) => ({
        id,
        label: name,
        hint: key,
        value: { id, key, name },
      }))}
      empty="No projects are chosen"
      {...props}
    />
  );
}

export function TypePicker({ types, ...props }: Props<CreateType> & { types: CreateType[] }) {
  return (
    <Picker
      label="Type"
      choices={types.map((type) => ({ id: type.id, label: type.name, value: type }))}
      empty="No type fits"
      {...props}
    />
  );
}

interface AssigneeProps extends Props<Person | null> {
  project: Project;
  current: Person | null;
}

export function AssigneePicker({ project, current, ...props }: AssigneeProps) {
  const account = useAccount();
  const { choices, error } = useChoices(async () => {
    const people = await peopleInProject(account, project);
    const others = people.map((person, index) => ({
      ...personChoice(person),
      hint: index === 0 ? "You" : undefined,
    }));
    return [...(current ? [LEAVE_TO_JIRA] : []), ...others];
  });
  return (
    <Picker
      label="Assignee"
      choices={choices}
      error={error}
      empty="Nobody can be assigned"
      {...props}
    />
  );
}

interface PriorityProps extends Props<Priority | null> {
  /** Those of the project. Empty when Jira does not list them. */
  priorities: Priority[];
  current: Priority | null;
}

export function PriorityPicker({ priorities, current, ...props }: PriorityProps) {
  const account = useAccount();
  const { choices, error } = useChoices(async () => {
    const offered = priorities.length > 0 ? priorities : await listPriorities(account);
    const others = offered.map((priority) => ({
      id: priority.id,
      label: priority.name,
      value: priority,
    }));
    return [...(current ? [LEAVE_TO_JIRA] : []), ...others];
  });
  return (
    <Picker
      label="Priority"
      choices={choices}
      error={error}
      empty="There are no priorities"
      {...props}
    />
  );
}
