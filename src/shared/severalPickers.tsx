// Changes a field of several issues at once. Every issue gets an ordinary change of its own, and only
// if it needs one.
import { useEffect, useEffectEvent, useState } from "react";
import {
  assignablePeople,
  fieldOptions,
  findFieldOptions,
  findIssueRows,
  formsOf,
  listLabels,
  listPriorities,
  type FieldValue,
  type Choice as Entry,
  type Edit,
  type Field,
  type FieldOption,
  type FormField,
  type FormGroup,
  type Issue,
} from "../backend";
import { isForSeveral, isLoaded, type SeveralField, type Ticked } from "./actions";
import { Avatar } from "./Avatar";
import { valueIn } from "./listFields";
import { findChoices, Picker, type Choice } from "./Picker";
import { personChoice, useChoices, useChoosing, withNewLabel } from "./pickers";
import type { Anchor } from "./Popover";
import { useAccount } from "./saved";
import {
  goneText,
  idsOf,
  inAll,
  keysOf,
  loadSamples,
  notLoadedText,
  onePerProject,
  projectsText,
  readRows,
  sentences,
  useSaveAll,
  type SeveralProps,
} from "./several";
import { SeveralStatusPicker } from "./severalStatus";
import { issuesText } from "./text";
import { inSections, sectionOf } from "./ValueInput";

export interface SeveralPicked {
  field: SeveralField;
  ticked: Ticked;
  anchor?: Anchor;
}

export function SeveralPicker({ field, ...props }: SeveralPicked & SeveralProps) {
  switch (field) {
    case "status":
      return <SeveralStatusPicker {...props} />;
    case "assignee":
      return <PersonPicker {...props} />;
    case "priority":
      return <PriorityPicker {...props} />;
    case "labels":
      return <LabelsPicker {...props} />;
    case "any":
      return <AnyPicker {...props} />;
    default:
      return <FieldEntriesPicker {...props} field={field} />;
  }
}

/** Only those of which Fettle knows what the field contains. */
async function readKnown(
  account: string,
  ticked: Ticked,
  field: "assignee" | "priority" | "labels",
) {
  const { rows, gone } = await readRows(account, ticked);
  const known = rows.filter((issue) => isLoaded(issue, field));
  if (known.length === 0) throw "These issues are not loaded yet.";
  const others = rows.filter((issue) => !known.includes(issue));
  return { known, note: sentences(goneText(gone), notLoadedText(others)) };
}

interface OneValueProps<T> extends SeveralProps {
  label: (count: number) => string;
  empty: string;
  load: (rows: Issue[]) => Promise<{ choices: Choice<T>[]; note?: string }>;
  field: "assignee" | "priority";
  /** What the issue has, or what it gets. */
  toEdit: (value: T) => Edit;
  valueOf: (issue: Issue) => T;
  idOf: (value: T) => string;
}

/** For a field with one value of which every list knows what it contains. */
function OneValuePicker<T>({ ticked, anchor, onClose, ...props }: OneValueProps<T>) {
  const account = useAccount();
  const { label, empty, toEdit, valueOf, idOf } = props;
  const [holders, setHolders] = useState<OneValueHolder[]>();
  const [note, setNote] = useState<string>();
  const { choices, error } = useChoices(async () => {
    const { known, note: missing } = await readKnown(account, ticked, props.field);
    const { choices, note } = await props.load(known);
    setHolders(
      known.map((issue) => {
        const value = valueOf(issue);
        return { id: issue.id, current: idOf(value), before: toEdit(value) };
      }),
    );
    setNote(sentences(note, missing));
    return choices;
  });
  return (
    <OneValueChoices
      {...{ ticked, anchor, onClose, holders, choices, error, note, empty, toEdit }}
      label={label(holders?.length ?? ticked.issues.length)}
    />
  );
}

/** An issue with its only value. */
interface OneValueHolder {
  id: string;
  /** The ID of the choice. */
  current: string;
  before: Edit;
}

interface OneValueChoicesProps<T> extends SeveralProps {
  label: string;
  empty: string;
  /** Both are missing while they load. */
  holders: OneValueHolder[] | undefined;
  choices: Choice<T>[] | undefined;
  error: string | undefined;
  note: string | undefined;
  toEdit: (value: T) => Edit;
}

/** Leaves out what all issues have. Choosing something closes the picker. */
function OneValueChoices<T>({ ticked, holders = [], ...props }: OneValueChoicesProps<T>) {
  const saveAll = useSaveAll(ticked);
  const { error, isBusy, run, clearError } = useChoosing(props.onClose);
  const choices = props.choices?.flatMap((choice) => {
    const count = holders.filter(({ current }) => current === choice.id).length;
    if (count === holders.length) return [];
    const remark = count > 0 ? `${count} of ${holders.length}` : undefined;
    return { ...choice, remark, value: choice };
  });
  return (
    <Picker
      label={props.label}
      anchor={props.anchor}
      choices={choices}
      error={props.error ?? error}
      note={props.note}
      empty={props.empty}
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(choice) =>
        run(() => {
          const others = holders.filter(({ current }) => current !== choice.id);
          const edit = props.toEdit(choice.value);
          return saveAll(others.map(({ id, before }) => ({ id, edit, before })));
        })
      }
      onClose={props.onClose}
    />
  );
}

function PersonPicker(props: SeveralProps) {
  const account = useAccount();
  return (
    <OneValuePicker
      {...props}
      label={(count) => `Assign ${issuesText(count)}`}
      empty="Nobody else can be assigned to all of them"
      field="assignee"
      load={async (rows) => {
        const projects = onePerProject(rows);
        const lists = await Promise.all(projects.map(({ id }) => assignablePeople(account, id)));
        const [user, ...others] = inAll(lists);
        if (!user) return { choices: [] };
        const isShorter = lists.some((list) => list.length > others.length + 1);
        return {
          choices: [
            { ...personChoice(user), hint: "You" },
            { id: "", label: "Unassigned", icon: <Avatar person={null} />, value: null },
            ...others.map(personChoice),
          ],
          note: isShorter
            ? `Only people who can be assigned in all ${projects.length} projects.`
            : undefined,
        };
      }}
      toEdit={(value) => ({ field: "assignee", value })}
      valueOf={(issue) => issue.assignee}
      idOf={(person) => person?.id ?? ""}
    />
  );
}

function PriorityPicker(props: SeveralProps) {
  const account = useAccount();
  return (
    <OneValuePicker
      {...props}
      label={(count) => `Change priority of ${issuesText(count)}`}
      empty="There are no other priorities"
      field="priority"
      load={async () => ({
        choices: (await listPriorities(account)).map((priority) => ({
          id: priority.id,
          label: priority.name,
          value: priority as Issue["priority"],
        })),
      })}
      toEdit={(value) => ({ field: "priority", value })}
      valueOf={(issue) => issue.priority}
      idOf={(priority) => priority?.id ?? ""}
    />
  );
}

/** An issue with what is in the field. Missing entries are unknown. */
interface Holder {
  id: string;
  key: string;
  entries: Entry[] | undefined;
  isRequired?: boolean;
}

interface Content {
  holders: Holder[];
  /** What all of them can get. */
  options: Choice<Entry>[];
  note?: string;
}

interface EntriesProps extends SeveralProps {
  name: string;
  /** Missing while it loads. */
  content: Content | undefined;
  error: string | undefined;
  canCreate?: boolean;
  empty: string;
  toEdit: (added: Entry[], removed: Entry[]) => Edit;
}

/**
 * For a field with several values. It shows what all issues have and what only some of them have. Only
 * what the user chooses changes, at once and in every issue that needs it.
 */
function EntriesPicker({ ticked, anchor, onClose, content, ...props }: EntriesProps) {
  const { name, canCreate } = props;
  const saveAll = useSaveAll(ticked);
  /** What the user has added to all issues here, or removed from all of them. */
  const [decided, setDecided] = useState(new Map<string, { entry: Entry; isIn: boolean }>());
  const [error, setError] = useState<string>();
  const [hint, setHint] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const holders = content?.holders ?? [];
  const count = content ? holders.length : ticked.issues.length;

  /** `undefined` when nobody knows. */
  const has = ({ entries }: Holder, { id }: Entry) =>
    decided.get(id)?.isIn ?? entries?.some((entry) => entry.id === id);
  // Jira can have thousands of labels, so this does not look for each of them in every issue.
  const counts = new Map<string, number>();
  for (const { entries = [] } of holders) {
    for (const { id } of entries) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  for (const [id, { isIn }] of decided) counts.set(id, isIn ? holders.length : 0);
  const countOf = ({ id }: Entry) => counts.get(id) ?? 0;

  const options = content?.options ?? [];
  const optionIds = new Set(options.map(({ id }) => id));
  const isOption = ({ id }: Entry) => optionIds.has(id);
  const inIssues = new Map(
    [
      ...holders.flatMap(({ entries = [] }) => entries),
      ...[...decided.values()].map(({ entry }) => entry),
    ].map((entry) => [entry.id, entry]),
  );
  const others = [...inIssues.values()].filter((entry) => !isOption(entry));
  // As it was at the beginning, so that nothing moves while the user chooses.
  const held = new Set(holders.flatMap(({ entries = [] }) => entries.map(({ id }) => id)));
  const names = new Map<string, number>();
  for (const { name } of [...others, ...options.map(({ value }) => value)]) {
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  const choices =
    content &&
    inSections(
      [...others.map(entryChoice), ...options].toSorted(
        (a, b) => Number(held.has(b.id)) - Number(held.has(a.id)),
      ),
    ).map(withCount);

  /** Two projects can have different entries with the same name. */
  function projectsOf({ id, name }: Entry) {
    if (names.get(name) === 1) return;
    const owners = holders.filter(({ entries }) => entries?.some((entry) => entry.id === id));
    return projectsText(owners);
  }

  function withCount(choice: Choice<Entry>): Choice<Entry> {
    const inHow = countOf(choice.value);
    const isMixed = inHow > 0 && inHow < count;
    return {
      ...choice,
      hint: held.has(choice.id) ? projectsOf(choice.value) : undefined,
      isChosen: isMixed ? "mixed" : inHow === count,
      remark: isMixed ? `${inHow} of ${count}` : undefined,
      hasMore: isMixed,
    };
  }

  async function change(entry: Entry, isIn: boolean) {
    // Which issues need the next change depends on whether this one is saved.
    if (isBusy) return;
    const targets = holders.filter((holder) => has(holder, entry) !== isIn);
    if (!isIn) {
      const isLast = (holder: Holder) =>
        holder.isRequired &&
        holder.entries &&
        ![...inIssues.values()].some((other) => other.id !== entry.id && has(holder, other));
      const last = targets.filter(isLast);
      if (last.length > 0) {
        return setHint(`Jira requires a value for ${name}. ${keysOf(last)} would have none.`);
      }
    }
    const before = decided;
    setDecided(new Map(before).set(entry.id, { entry, isIn }));
    setHint(undefined);
    setError(undefined);
    setBusy(true);
    try {
      const edit = isIn ? props.toEdit([entry], []) : props.toEdit([], [entry]);
      await saveAll(targets.map(({ id }) => ({ id, edit })));
    } catch (error) {
      setDecided(before);
      setError(String(error));
    }
    setBusy(false);
  }

  function choose(entry: Entry) {
    if (countOf(entry) === count) return void change(entry, false);
    if (canCreate || isOption(entry)) return void change(entry, true);
    setHint(`Not all of these issues can get ${entry.name}. You can only remove it.`);
  }

  return (
    <Picker
      label={`Change ${name} of ${issuesText(count)}`}
      anchor={anchor}
      choices={choices}
      find={(query) => {
        if (!choices) return;
        const found = findChoices(choices, query);
        return canCreate
          ? withNewLabel(found, choices, query, (label) => ({ id: label, name: label }))
          : found;
      }}
      onQuery={() => {
        setError(undefined);
        setHint(undefined);
      }}
      error={props.error ?? error}
      isBusy={isBusy}
      note={sentences(hint, content?.note)}
      empty={props.empty}
      onChoose={choose}
      onMore={(entry) => void change(entry, false)}
      moreLabel="Remove"
      onClose={onClose}
    />
  );
}

const entryChoice = (entry: Entry): Choice<Entry> => ({
  id: entry.id,
  label: entry.name,
  value: entry,
});

function LabelsPicker(props: SeveralProps) {
  const account = useAccount();
  const [content, setContent] = useState<Content>();
  const [error, setError] = useState<string>();
  const toEntry = (label: string) => ({ id: label, name: label });
  const start = useEffectEvent(async () => {
    const [{ known, note }, labels] = await Promise.all([
      readKnown(account, props.ticked, "labels"),
      listLabels(account),
    ]);
    setContent({
      holders: known.map(({ id, key, labels }) => ({ id, key, entries: labels.map(toEntry) })),
      options: labels.map(toEntry).map(entryChoice),
      note,
    });
  });
  useEffect(() => {
    start().catch((error) => setError(String(error)));
  }, []);
  const names = (entries: Entry[]) => entries.map(({ name }) => name);
  return (
    <EntriesPicker
      {...props}
      name="labels"
      content={content}
      error={error}
      canCreate
      empty="Type to add the first label"
      toEdit={(added, removed) => ({
        field: "labels",
        value: { added: names(added), removed: names(removed) },
      })}
    />
  );
}

/** What can change in the issues. One of them is enough for all others with the same form. */
async function loadForms(account: string, issues: Issue[]) {
  const { found: groups, reason } = await loadSamples(
    account,
    () => formsOf(account, idsOf(issues)),
    (groups) => groups.flatMap(({ fields, issueIds }) => (fields === null ? [issueIds] : [])),
  );
  return { groups, reason };
}

const formsReason = (groups: FormGroup[], reason: string | undefined) =>
  groups.some(({ fields }) => fields === null)
    ? (reason ?? "The fields of these issues are not loaded yet.")
    : undefined;

/** Asks for one of the fields that have no key of their own, and then for its values. */
function AnyPicker(props: SeveralProps) {
  const account = useAccount();
  const { ticked, anchor, onClose } = props;
  const [field, setField] = useState<FormField>();
  const loaded = useChoices(async () => {
    const { groups, reason } = await loadForms(account, ticked.issues);
    const found = new Map<string, { field: FormField; count: number }>();
    for (const { issueIds, fields } of groups) {
      for (const field of fields ?? []) {
        if (!isForSeveral(field.type)) continue;
        const count = found.get(field.id)?.count ?? 0;
        found.set(field.id, { field, count: count + issueIds.length });
      }
    }
    const problem = formsReason(groups, reason);
    if (found.size === 0 && problem) throw problem;
    return [...found.values()].map(({ field, count }) => ({
      id: field.id,
      label: field.name,
      remark: count < ticked.issues.length ? `${count} of ${ticked.issues.length}` : undefined,
      value: field,
    }));
  });
  if (field) return <FieldEntriesPicker {...props} field={field} />;
  return (
    <Picker
      label={`Change a field of ${issuesText(ticked.issues.length)}`}
      placeholder="Which field?"
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error}
      empty="No other field can change in several issues at once"
      onChoose={setField}
      onClose={onClose}
    />
  );
}

/** For versions, components and sprints. */
function FieldEntriesPicker(props: SeveralProps & { field: Field }) {
  const { field } = props;
  const { id, name, type } = field;
  const loaded = useContent(props.ticked, field);
  if (type === "sprint") return <OneEntryPicker {...props} {...loaded} />;
  return (
    <EntriesPicker
      {...props}
      {...loaded}
      name={name}
      empty="There is nothing that all of them can get"
      toEdit={(added, removed) => ({
        field: "entries",
        value: { id, name, type, added, removed },
      })}
    />
  );
}

/** What is in the field, and what all of the issues can get. */
function useContent(ticked: Ticked, field: Field) {
  const account = useAccount();
  const { id, name, type } = field;
  const [content, setContent] = useState<Content>();
  const [error, setError] = useState<string>();

  const start = useEffectEvent(async () => {
    const { groups, reason } = await loadForms(account, ticked.issues);
    const asked = new Map<string, FormField>();
    for (const { issueIds, fields } of groups) {
      const own = fields?.find((other) => other.id === id && other.type === type);
      if (own) for (const issueId of issueIds) asked.set(issueId, own);
    }
    const { rows, gone } = await readRows(account, ticked, id);
    const able = rows.filter((issue) => asked.has(issue.id));
    const unknown = new Set(groups.flatMap((group) => (group.fields ? [] : group.issueIds)));
    const unable = rows.filter((issue) => !asked.has(issue.id) && !unknown.has(issue.id));
    const unloaded = rows.filter((issue) => unknown.has(issue.id));
    if (able.length === 0) {
      throw formsReason(groups, reason) ?? `Jira does not let you change ${name} of these issues.`;
    }

    const toHolder = (issue: Issue): Holder => {
      const value = valueIn(issue, id);
      const entries = value?.kind === "choices" ? value.content : [];
      return {
        id: issue.id,
        key: issue.key,
        entries: value === undefined ? undefined : entries,
        isRequired: asked.get(issue.id)?.isRequired,
      };
    };
    const projects = onePerProject(able);
    const fixed = sentences(
      goneText(gone),
      unable.length > 0 && `${name} cannot change in ${keysOf(unable)}.`,
      notLoadedText(unloaded),
      projects.length > 1 && `Only what all ${projects.length} projects have can be added.`,
    );
    let known: Omit<Content, "note"> = { holders: able.map(toHolder), options: [] };
    const problems: string[] = [];
    // Before both are there, a click could add what it should remove.
    let hasOptions = false;
    let hasValues = false;
    const show = (change: Partial<typeof known>) => {
      known = { ...known, ...change };
      if (hasOptions && hasValues) setContent({ ...known, note: sentences(fixed, ...problems) });
    };

    async function loadOptions() {
      const read = (load: (issue: Issue) => Promise<FieldOption[] | null>) =>
        Promise.all(projects.map(load));
      const common = (lists: FieldOption[][]) => {
        hasOptions = true;
        show({ options: inSections(inAll(lists).map(optionChoice)) });
      };
      const saved = await read((issue) => fieldOptions(account, issue.id, id));
      const isKnown = saved.every((list) => list !== null);
      if (isKnown) common(saved);
      // Someone can have added a version or a sprint meanwhile.
      if (isKnown && type === "components") return;
      try {
        common(
          (await read((issue) => findFieldOptions(account, issue.id, field, ""))).map(
            (l) => l ?? [],
          ),
        );
      } catch (error) {
        if (isKnown) return;
        // What the issues have can still be removed.
        problems.push(`Nothing can be added now. ${String(error)}`);
        common([]);
      }
    }

    async function loadValues() {
      const unknown = known.holders.filter(({ entries }) => !entries);
      if (unknown.length === 0) return;
      let problem = "";
      try {
        const found = await findIssueRows(
          account,
          unknown.map((holder) => holder.id),
          id,
        );
        const holders = new Map(found.map((issue) => [issue.id, toHolder(issue)]));
        show({ holders: known.holders.map((holder) => holders.get(holder.id) ?? holder) });
      } catch (error) {
        problem = String(error);
      }
      const left = known.holders.filter(({ entries }) => !entries);
      if (left.length === 0) return;
      const text = `Nobody knows what ${keysOf(left)} ${left.length === 1 ? "has" : "have"}.`;
      problems.push(problem ? `${text} ${problem}` : text);
    }

    async function loadAllValues() {
      await loadValues();
      hasValues = true;
      show({});
    }

    await Promise.all([loadOptions(), loadAllValues()]);
  });
  useEffect(() => {
    start().catch((error) => setError(String(error)));
  }, []);

  return { content, error };
}

/** For a field with one value. Without knowing it, nobody could say what the change replaces. */
function OneEntryPicker({
  field: { id, name, type },
  content,
  ...props
}: SeveralProps & { field: Field; content: Content | undefined; error: string | undefined }) {
  const toEdit = (entries: Entry[]): Edit => {
    const value: FieldValue | null =
      entries.length > 0 ? { kind: "choices", content: entries } : null;
    return { field: "field", value: { id, name, type, value } };
  };
  const known = content?.holders.flatMap(({ entries, ...holder }) =>
    entries ? { ...holder, entries } : [],
  );
  const canBeEmpty = known?.every(({ isRequired }) => !isRequired);
  const none: Choice<Entry | null> = { id: "", label: "None", value: null };
  return (
    <OneValueChoices
      {...props}
      label={`Change ${name} of ${issuesText((known ?? props.ticked.issues).length)}`}
      empty="There is nothing else that all of them can get"
      holders={known?.map(({ id, entries }) => ({
        id,
        current: entries[0]?.id ?? "",
        before: toEdit(entries),
      }))}
      choices={content && [...(canBeEmpty ? [none] : []), ...content.options]}
      note={content?.note}
      toEdit={(entry) => toEdit(entry ? [entry] : [])}
    />
  );
}

const optionChoice = ({ id, name, isReleased }: FieldOption): Choice<Entry> => ({
  ...entryChoice({ id, name }),
  section: sectionOf(isReleased),
});
