// What the user can choose for a field of an issue.
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  assignablePeople,
  listLabels,
  listPriorities,
  possibleParents,
  type Issue,
  type Parent,
  type Person,
  type Resolution,
} from "../backend";
import { Avatar } from "./Avatar";
import { DayPicker } from "./DayPicker";
import { findChoices, Picker, type Choice } from "./Picker";
import type { Anchor } from "./Popover";
import { saveEdit, useAccount, useSaved } from "./saved";
import { findTarget, leadsTo, SiteContext } from "./urls";

export interface PickerProps {
  /**
   * As it was when the picker opened. A sync can bring the value of someone else after that, which
   * must not be replaced unnoticed.
   */
  issue: Issue;
  anchor?: Anchor;
  onClose: () => void;
}

export const personChoice = (person: Person) => ({
  id: person.id,
  label: person.name,
  icon: <Avatar person={person} />,
  value: person,
});

export const resolutionChoice = (resolution: Resolution) => ({
  id: resolution.id,
  label: resolution.name,
  value: resolution,
});

export function PersonPicker({ issue, anchor, onClose }: PickerProps) {
  const account = useAccount();
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  const loaded = useChoices(async () => {
    const [user, ...others] = await assignablePeople(account, issue.id);
    if (!user) return [];
    return [
      { ...personChoice(user), hint: "You" },
      { id: "", label: "Unassigned", icon: <Avatar person={null} />, value: null },
      ...others.map(personChoice),
    ].filter(({ id }) => id !== (issue.assignee?.id ?? ""));
  });

  return (
    <Picker
      label={`Assign ${issue.key}`}
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error ?? error}
      empty="Nobody else can be assigned"
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(person) =>
        run(() =>
          saveEdit(
            account,
            issue.id,
            { field: "assignee", value: person },
            { field: "assignee", value: issue.assignee },
          ),
        )
      }
      onClose={onClose}
    />
  );
}

export function PriorityPicker({ issue, anchor, onClose }: PickerProps) {
  const account = useAccount();
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  const loaded = useChoices(async () =>
    (await listPriorities(account))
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
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(priority) =>
        run(() =>
          saveEdit(
            account,
            issue.id,
            { field: "priority", value: priority },
            { field: "priority", value: issue.priority },
          ),
        )
      }
      onClose={onClose}
    />
  );
}

/** Every choice counts at once. */
export function LabelsPicker({ issue, anchor, onClose }: PickerProps) {
  const account = useAccount();
  const { chosen, toggle, error, setError } = useToggling(
    issue.labels,
    (label) => label,
    (value) => saveEdit(account, issue.id, { field: "labels", value }),
  );

  return (
    <LabelChoices
      label={`Change labels of ${issue.key}`}
      anchor={anchor}
      chosen={chosen}
      error={error}
      onQuery={() => setError(undefined)}
      onToggle={toggle}
      onClose={onClose}
    />
  );
}

interface LabelChoicesProps {
  label: string;
  anchor?: Anchor;
  chosen: string[];
  /** Why the last choice could not be saved. */
  error?: string;
  onQuery?: () => void;
  onToggle: (label: string) => void;
  onClose: () => void;
}

/** Adds what the user has typed to the `found` ones, unless it is one of `all`. */
export function withNewLabel<T>(
  found: Choice<T>[],
  all: Choice<T>[],
  query: string,
  toValue: (label: string) => T,
): Choice<T>[] {
  // Jira does not allow spaces in a label.
  const label = query.trim().replace(/\s+/g, "-");
  if (all.some(({ id }) => id === label)) return found;
  return [...found, { id: `new ${label}`, label: `Add "${label}"`, value: toValue(label) }];
}

/** Stays open, so that several labels can be chosen. */
export function LabelChoices(props: LabelChoicesProps) {
  const account = useAccount();
  const { label, anchor, chosen, error, onToggle, onClose } = props;
  const [first] = useState(chosen);
  const toChoice = (label: string) => ({ id: label, label, value: label });
  const loaded = useChoices(async () =>
    [...new Set([...first, ...(await listLabels(account))])].map(toChoice),
  );
  const isNew = (label: string) => !loaded.choices?.some(({ id }) => id === label);
  const choices =
    loaded.choices &&
    [...loaded.choices, ...chosen.filter(isNew).map(toChoice)].map((choice) => ({
      ...choice,
      isChosen: chosen.includes(choice.id),
    }));

  return (
    <Picker
      label={label}
      anchor={anchor}
      choices={choices}
      find={(query) =>
        choices && withNewLabel(findChoices(choices, query), choices, query, (label) => label)
      }
      onQuery={props.onQuery}
      error={loaded.error ?? error}
      empty="Type to add the first label"
      onChoose={onToggle}
      onClose={onClose}
    />
  );
}

export function DuePicker({ issue, anchor, onClose }: PickerProps) {
  const account = useAccount();
  const { error, run } = useChoosing(onClose);
  return (
    <DayPicker
      label={`Change due date of ${issue.key}`}
      name="due date"
      value={issue.due}
      anchor={anchor}
      error={error}
      onChoose={(day) =>
        run(() =>
          saveEdit(
            account,
            issue.id,
            { field: "due", value: day },
            { field: "due", value: issue.due },
          ),
        )
      }
      onClose={onClose}
    />
  );
}

/** Searches the saved issues of the same project. */
export function ParentPicker({ issue, anchor, onClose }: PickerProps) {
  const account = useAccount();
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  return (
    <ParentChoices
      label={`Change parent of ${issue.key}`}
      anchor={anchor}
      search={(query) => possibleParents(account, issue.id, query)}
      current={issue.parent}
      // A subtask cannot be without one.
      canRemove={!issue.kind?.isSubtask}
      error={error}
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(parent) => {
        const value = parent && { id: parent.id, key: parent.key, summary: parent.summary };
        void run(() =>
          saveEdit(
            account,
            issue.id,
            { field: "parent", value },
            { field: "parent", value: issue.parent },
          ),
        );
      }}
      onClose={onClose}
    />
  );
}

interface ParentChoicesProps {
  label: string;
  anchor?: Anchor;
  search: (query: string) => Promise<Issue[]>;
  current: Parent | null;
  canRemove: boolean;
  error?: string;
  onQuery?: () => void;
  isBusy?: boolean;
  onChoose: (parent: Issue | null) => void;
  onClose: () => void;
}

export function ParentChoices(props: ParentChoicesProps) {
  const { label, anchor, search, current, error, isBusy, onChoose, onClose } = props;
  const [query, setQuery] = useState("");
  const { elsewhere } = findTarget(query, [], use(SiteContext));
  const { shown, error: searchError } = useIssueChoices(query, async () =>
    elsewhere ? [] : search(query),
  );

  const parents = shown?.issues
    .filter(({ id }) => id !== current?.id)
    .map((parent) => ({
      id: parent.id,
      label: `${parent.key} ${parent.summary}`,
      hint: parent.kind?.name,
      value: parent,
    }));

  return (
    <Picker
      label={label}
      anchor={anchor}
      width={400}
      choices={
        parents && current && props.canRemove
          ? [{ id: "", label: "No parent", value: null }, ...parents]
          : parents
      }
      find={() => parents}
      onQuery={(query) => {
        props.onQuery?.();
        setQuery(query);
      }}
      error={elsewhere ? leadsTo(elsewhere) : (searchError ?? error)}
      empty="No saved issue of this project fits"
      isBusy={isBusy}
      onChoose={(parent) => {
        // The results may still belong to what was typed before.
        if (shown?.query === query) onChoose(parent);
      }}
      onClose={onClose}
    />
  );
}

export function useIssueChoices(query: string, read: () => Promise<Issue[]>) {
  const [shown, setShown] = useState<{ query: string; issues: Issue[] }>();
  const { value: found, error } = useSaved({
    key: query,
    read: async () => ({ query, issues: await read() }),
    isAffected: ({ issues }) => issues.length > 0,
  });
  // The last results stay until the next ones are there, so that the list does not flicker.
  if (found && found !== shown) setShown(found);
  return { shown, error };
}

/** Loads the choices once, when the picker opens. */
export function useChoices<T>(load: () => Promise<Choice<T>[]>) {
  const [choices, setChoices] = useState<Choice<T>[]>();
  const [error, setError] = useState<string>();
  const start = useEffectEvent(() => {
    load().then(setChoices, (error) => setError(String(error)));
  });
  useEffect(() => start(), []);
  return { choices, error };
}

/** Takes one choice at a time and then closes the picker, or shows why the choice failed. */
export function useChoosing(onClose: () => void) {
  const [error, setError] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  /** `choose` asks `isOpen` after waiting for Jira, because the user can press Esc meanwhile. */
  async function run(choose: (isOpen: () => boolean) => Promise<"stay" | void>) {
    if (isBusy) return;
    setError(undefined);
    setBusy(true);
    try {
      const next = await choose(() => isOpen.current);
      if (next !== "stay" && isOpen.current) onClose();
    } catch (error) {
      setError(String(error));
    }
    setBusy(false);
  }
  return { error, isBusy, run, setError, clearError: () => setError(undefined) };
}

/** Takes any number of choices, each of which counts at once. */
export function useToggling<T>(
  first: T[],
  idOf: (entry: T) => string,
  save: (change: { added: T[]; removed: T[] }) => Promise<unknown>,
) {
  const [chosen, setChosen] = useState(first);
  const [error, setError] = useState<string>();

  async function toggle(entry: T) {
    const id = idOf(entry);
    const change = (entries: T[], isAdded: boolean) =>
      isAdded ? [...entries, entry] : entries.filter((other) => idOf(other) !== id);
    const isAdded = !chosen.some((other) => idOf(other) === id);
    setChosen((entries) => change(entries, isAdded));
    setError(undefined);
    try {
      await save(isAdded ? { added: [entry], removed: [] } : { added: [], removed: [entry] });
    } catch (error) {
      setChosen((entries) => change(entries, !isAdded));
      setError(String(error));
    }
  }
  return { chosen, toggle, error, setError };
}
