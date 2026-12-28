// What the user can choose for a field of an issue.
import { useEffect, useEffectEvent, useState } from "react";
import {
  assignablePeople,
  listPriorities,
  loadIssue,
  openInJira,
  readIssue,
  type Issue,
  type Transition,
} from "../backend";
import type { Field } from "./actions";
import { Picker, type Choice } from "./Picker";
import type { Anchor } from "./Popover";
import { saveEdit } from "./saved";
import { StatusIcon } from "./StatusIcon";

interface Props {
  issue: Issue;
  anchor?: Anchor;
  onClose: () => void;
}

export function FieldPicker({ field, ...props }: Props & { field: Field }) {
  switch (field) {
    case "status":
      return <StatusPicker {...props} />;
    case "assignee":
      return <PersonPicker {...props} />;
    case "priority":
      return <PriorityPicker {...props} />;
  }
}

/** Asks for the resolution as well when Jira requires one. */
export function StatusPicker(props: Props) {
  const { issue, anchor, onClose } = props;
  const [chosen, setChosen] = useState<Transition>();
  const [error, run] = useErrorOf();
  const loaded = useChoices(async () => {
    const transitions = (await readTransitions(issue.id)) ?? (await loadTransitions(issue.id));
    return transitions
      .filter(({ to }) => to.id !== issue.status.id)
      .map((transition) => ({
        id: transition.to.id,
        label: transition.to.name,
        icon: <StatusIcon category={transition.to.category} />,
        hint: transition.needsInput ? "Opens in Jira" : undefined,
        value: transition,
      }));
  });

  async function choose(transition: Transition) {
    if (transition.hasUnknownForm) {
      const transitions = await loadTransitions(issue.id);
      const known = transitions.find(({ to }) => to.id === transition.to.id);
      if (!known) throw "Jira does not allow this status any more.";
      transition = known;
    }
    if (transition.needsInput) await openInJira(issue.id);
    else if (transition.resolutions.length > 0) return setChosen(transition);
    else await saveEdit(issue.id, { field: "status", value: transition.to });
    onClose();
  }

  if (chosen) return <ResolutionPicker {...props} transition={chosen} />;
  return (
    <Picker
      label={`Change status of ${issue.key}`}
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error ?? error}
      empty="Jira allows no other status for this issue"
      onChoose={(transition) => run(choose(transition))}
      onClose={onClose}
    />
  );
}

/** Changes the status together with the resolution that Jira requires for it. */
export function ResolutionPicker({
  issue,
  transition: { to, resolutions },
  anchor,
  onClose,
}: Props & { transition: Transition }) {
  const [error, run] = useErrorOf();
  return (
    <Picker
      label={`Resolution for ${to.name}`}
      anchor={anchor}
      choices={resolutions.map((resolution) => ({
        id: resolution.id,
        label: resolution.name,
        value: resolution,
      }))}
      error={error}
      empty=""
      onChoose={(resolution) =>
        run(saveEdit(issue.id, { field: "status", value: { ...to, resolution } }).then(onClose))
      }
      onClose={onClose}
    />
  );
}

export function PersonPicker({ issue, anchor, onClose }: Props) {
  const [error, run] = useErrorOf();
  const loaded = useChoices(async () => {
    const [user, ...others] = await assignablePeople(issue.id);
    return [
      { id: user.id, label: user.name, hint: "You", value: user },
      { id: "", label: "Unassigned", value: null },
      ...others.map((person) => ({ id: person.id, label: person.name, value: person })),
    ].filter(({ id }) => id !== (issue.assignee?.id ?? ""));
  });

  return (
    <Picker
      label={`Assign ${issue.key}`}
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error ?? error}
      empty="Nobody else can be assigned"
      onChoose={(person) => 
        run(saveEdit(issue.id, { field: "assignee", value: person }).then(onClose))
      }
      onClose={onClose}
    />
  );
}

export function PriorityPicker({ issue, anchor, onClose }: Props) {
  const [error, run] = useErrorOf();
  const loaded = useChoices(async () =>
    (await listPriorities())
      .filter(({ id }) => id !== issue.priority?.id)
      .map((priority) => ({ id: priority.id, label: priority.name, value: priority })),
  );

  return (
    <Picker
      label={`Change priority of ${issue.key}`}
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error ?? error}
      empty="There are no other priorities"
      onChoose={(priority) => 
        run(saveEdit(issue.id, { field: "priority", value: priority }).then(onClose))
      }
      onClose={onClose}
    />
  );
}

/** `null` when Fettle has not loaded them. */
const readTransitions = async (id: string) => (await readIssue(id))?.transitions ?? null;

/** Throws texts like the backend does, because the picker shows them as they are. */
async function loadTransitions(id: string) {
  await loadIssue(id);
  const transitions = await readTransitions(id);
  if (!transitions) throw "The possible statuses of this issue are not loaded yet.";
  return transitions;
}

/** Loads the choices once, when the picker opens. */
function useChoices<T>(load: () => Promise<Choice<T>[]>) {
  const [choices, setChoices] = useState<Choice<T>[]>();
  const [error, setError] = useState<string>();
  const start = useEffectEvent(() => {
    load().then(setChoices, (error) => setError(String(error)));
  });
  useEffect(() => start(), []);
  return { choices, error };
}

/** Shows why a change could not be saved. */
function useErrorOf() {
  const [error, setError] = useState<string>();
  const run = (change: Promise<unknown>) => {
    change.catch((error) => setError(String(error)));
  };
  return [error, run] as const;
}
