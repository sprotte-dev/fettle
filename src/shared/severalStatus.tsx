// Changes the status of several issues. Jira decides for each of them what is possible and what it
// asks for, so the user sees in advance for how many it works.
import { use, useState } from "react";
import {
  findIssueRows,
  loadTransitions,
  readIssueRows,
  transitionsOf,
  type FormField,
  type Issue,
  type NewStatus,
  type Resolution,
  type Status,
  type StatusWay,
} from "../backend";
import type { People } from "../editor/Editor";
import type { Ticked } from "./actions";
import { AnswerForm, type Filled } from "./AnswerForm";
import { DraftsContext, statusForm, type Drafts } from "./drafts";
import { valueOf } from "./filled";
import { valueIn } from "./listFields";
import { Picker } from "./Picker";
import { useChoices, useChoosing } from "./pickers";
import { useAccount } from "./saved";
import {
  allKeysOf,
  goneText,
  idsOf,
  inAll,
  keysOf,
  loadSamples,
  notLoadedText,
  onePerProject,
  onePerType,
  projectsText,
  readRows,
  sentences,
  typeOf,
  useSaveAll,
  type SeveralProps,
} from "./several";
import { StatusIcon } from "./StatusIcon";
import { ResolutionPicker } from "./statusPickers";
import { issuesText } from "./text";
import { optionsOf, peopleOf } from "./valuePickers";
import type { OptionSource } from "./ValueInput";

interface Saved {
  rows: Issue[];
  gone: Issue[];
  /** By issue. Missing until Fettle has loaded them. */
  transitions: Map<string, StatusWay[]>;
}

interface Way {
  issue: Issue;
  transition: StatusWay;
  /** Jira asks for a resolution, and the issue has this one already. */
  kept?: Resolution;
}

/** What a status would mean for the issues that do not have it yet. */
interface Plan {
  able: Way[];
  /** Possible, but nobody knows yet what Jira asks for. */
  unsure: Way[];
  /** Jira does not allow it. */
  refused: Issue[];
  /** Jira asks for something that Fettle cannot fill in. */
  onlyInJira: Way[];
  notLoaded: Issue[];
  /** The user has begun to fill in the form of a single one. Changing it here would drop that. */
  unfinished: Issue[];
  /** Jira asks for a resolution, but not for the one that the issue has. */
  resolved: Issue[];
}

/** A required field, with the issues that have no value in it. */
interface Question {
  field: FormField;
  issues: Issue[];
}

/** With what the user has to fill in first, once for all. */
interface Chosen extends Plan {
  to: Status;
  resolutions: Resolution[];
  questions: Question[];
}

async function readSaved(account: string, ticked: Ticked): Promise<Saved> {
  const { rows, gone } = await readRows(account, ticked);
  const changes = await transitionsOf(account, idsOf(rows));
  const transitions = new Map(
    changes.flatMap(({ issueId, transitions }) =>
      transitions ? [[issueId, transitions] as const] : [],
    ),
  );
  return { rows, gone, transitions };
}

/**
 * Asks Jira for what is missing. Without an answer, the other issues can still change. They all stay
 * as they were before that. Otherwise the change would hide that someone else was faster.
 */
async function loadSaved(account: string, ticked: Ticked) {
  const saved = await readSaved(account, ticked);
  const unknown = saved.rows.filter(({ id }) => !saved.transitions.has(id));
  if (unknown.length === 0) return { saved };
  try {
    await loadTransitions(account, idsOf(unknown));
  } catch (error) {
    return { saved, reason: String(error) };
  }
  const { transitions } = await readSaved(account, ticked);
  return { saved: { ...saved, transitions } };
}

function planFor(statusId: string, { rows, transitions }: Saved): Plan {
  const plan: Plan = {
    able: [],
    unsure: [],
    refused: [],
    onlyInJira: [],
    notLoaded: [],
    // Only known once the user has chosen the status, see `withQuestions`.
    unfinished: [],
    resolved: [],
  };
  for (const issue of rows) {
    if (issue.status.id === statusId) continue;
    const ways = transitions.get(issue.id);
    const transition = ways?.find(({ to }) => to.id === statusId);
    if (!ways) plan.notLoaded.push(issue);
    else if (!transition) plan.refused.push(issue);
    else if (transition.needsInput) plan.onlyInJira.push({ issue, transition });
    else (transition.hasUnknownForm ? plan.unsure : plan.able).push({ issue, transition });
  }
  return plan;
}

const issuesOf = (ways: Way[]) => ways.map(({ issue }) => issue);

const unableIn = ({ refused, onlyInJira, notLoaded, unfinished, resolved }: Plan) => [
  ...refused,
  ...issuesOf(onlyInJira),
  ...notLoaded,
  ...unfinished,
  ...resolved,
];

const unableText = (
  { refused, onlyInJira, notLoaded, unfinished, resolved }: Plan,
  namesOf = keysOf,
) =>
  sentences(
    refused.length > 0 && `Jira does not allow it for ${namesOf(refused)}.`,
    onlyInJira.length > 0 &&
      `Jira asks for more than Fettle can fill in: ${namesOf(issuesOf(onlyInJira))}.`,
    unfinished.length > 0 &&
      `You have begun to fill in this status, so finish or discard that first: ${namesOf(unfinished)}.`,
    resolved.length > 0 &&
      `Jira needs another resolution than the one they have, so change these on their own: ${namesOf(resolved)}.`,
    notLoadedText(notLoaded, namesOf),
  );

/** With the statuses first that most of the issues can get. */
function statusChoices(saved: Saved) {
  const { rows, transitions } = saved;
  const statuses = new Map(
    [...transitions.values()].flatMap((ways) => ways.map(({ to }) => [to.id, to] as const)),
  );
  const names = [...statuses.values()].map(({ name }) => name);
  const choices = [...statuses.values()].flatMap((to) => {
    const plan = planFor(to.id, saved);
    const able = issuesOf([...plan.able, ...plan.unsure]);
    const count = unableIn(plan).length;
    if (able.length + count === 0) return [];
    // Two projects can have different statuses with the same name.
    const isUnique = names.filter((name) => name === to.name).length === 1;
    const choice = {
      id: to.id,
      label: to.name,
      icon: <StatusIcon status={to} />,
      hint: isUnique ? undefined : projectsText(able),
      remark: count > 0 ? `${count} of ${rows.length} cannot` : undefined,
      value: to,
    };
    return [{ choice, count }];
  });
  return choices.toSorted((a, b) => a.count - b.count).map(({ choice }) => choice);
}

/**
 * Loads one issue for each form of the status that is not known yet. The issues stay as they were
 * when the picker opened, see `loadSaved`.
 */
async function completePlan(account: string, ticked: Ticked, { id }: Status, { rows }: Saved) {
  const { found, reason } = await loadSamples(
    account,
    async () => ({ ...(await readSaved(account, ticked)), rows }),
    (saved) => {
      const groups = new Map<string, string[]>();
      for (const { issue, transition } of planFor(id, saved).unsure) {
        const form = `${typeOf(issue)} ${transition.id}`;
        groups.set(form, [...(groups.get(form) ?? []), issue.id]);
      }
      return [...groups.values()];
    },
  );
  const { unsure, ...plan } = planFor(id, found);
  const notLoaded = [...plan.notLoaded, ...issuesOf(unsure)];
  return { plan: { ...plan, unsure: [], notLoaded }, reason };
}

/** What the issues have in the field, by ID. `undefined` for those of which nobody knows it. */
async function valuesOf(account: string, issues: Issue[], fieldId: string) {
  const isKnown = (issue: Issue) => valueIn(issue, fieldId) !== undefined;
  const rows = await readIssueRows(account, idsOf(issues), fieldId);
  const unknown = rows.filter((issue) => !isKnown(issue));
  const found =
    unknown.length > 0 ? await findIssueRows(account, idsOf(unknown), fieldId).catch(() => []) : [];
  return new Map([...rows, ...found].map((issue) => [issue.id, valueIn(issue, fieldId)]));
}

/**
 * Those without a value in the field. Jira keeps what the others have. Without an answer, the user
 * fills it in for these as well. If one of them does have a value, the change is refused instead of
 * replacing it.
 */
async function withoutValue(account: string, issues: Issue[], fieldId: string) {
  const values = await valuesOf(account, issues, fieldId);
  return issues.filter(({ id }) => !values.get(id));
}

const asksForResolution = ({ transition, kept }: Way) => !kept && transition.resolutions.length > 0;

/**
 * An issue that has a resolution already keeps it, because the user does not see it here. Nothing
 * else would stop the new one from replacing it.
 */
async function keepResolutions(account: string, ways: Way[]) {
  const values = await valuesOf(account, issuesOf(ways.filter(asksForResolution)), "resolution");
  const able: Way[] = [];
  const resolved: Issue[] = [];
  const unknown: Issue[] = [];
  for (const way of ways) {
    const { issue, transition } = way;
    const value = values.get(issue.id);
    const own = value?.kind === "choices" ? value.content[0] : undefined;
    const kept = transition.resolutions.find(({ id }) => id === own?.id);
    if (own && !kept) resolved.push(issue);
    else if (asksForResolution(way) && value === undefined) unknown.push(issue);
    else able.push({ ...way, kept });
  }
  return { able, resolved, unknown };
}

function commonResolutions(able: Way[], to: Status) {
  const asking = able.filter(asksForResolution).map(({ transition }) => transition.resolutions);
  const resolutions = inAll(asking);
  if (asking.length > 0 && resolutions.length === 0) {
    throw `These issues have no resolution for ${to.name} in common. Change them separately.`;
  }
  return resolutions;
}

/** What the issues lack, also in fields that Fettle cannot fill in. */
async function missingFields(account: string, ways: Way[]): Promise<Question[]> {
  const asked = new Map<string, Question>();
  for (const { issue, transition } of ways) {
    for (const field of transition.fields) {
      // Whether Fettle can fill in a field also depends on the transition.
      const key = `${field.id} ${field.type}`;
      asked.set(key, { field, issues: [...(asked.get(key)?.issues ?? []), issue] });
    }
  }
  return Promise.all(
    [...asked.values()].map(async ({ field, issues }) => ({
      field,
      issues: await withoutValue(account, issues, field.id),
    })),
  );
}

/**
 * With what the user has to fill in. Only now is it certain which issues Fettle cannot change,
 * because one without its details can have a value in the field that Jira asks for.
 */
async function withQuestions(
  account: string,
  plan: Plan,
  to: Status,
  drafts: Drafts,
): Promise<Chosen> {
  const ways = [...plan.able, ...plan.onlyInJira];
  const missing = await missingFields(account, ways);
  const beyond = new Set(
    missing.flatMap(({ field, issues }) => (field.type === "other" ? issues : [])),
  );
  const possible = ways.filter(({ issue }) => !beyond.has(issue));
  const field = statusForm(to.id);
  await Promise.all(possible.map(({ issue }) => drafts.read(issue.id, field)));
  // One that cannot be read counts as well.
  const isUnfinished = ({ issue }: Way) => drafts.state(issue.id, field).draft !== null;
  const finished = possible.filter((way) => !isUnfinished(way));
  const { able, resolved, unknown } = await keepResolutions(account, finished);
  const left = new Set(issuesOf(able));
  const questions = missing.map(({ field, issues }) => ({
    field,
    issues: issues.filter((issue) => left.has(issue)),
  }));
  return {
    ...plan,
    to,
    able,
    onlyInJira: ways.filter(({ issue }) => beyond.has(issue)),
    notLoaded: [...plan.notLoaded, ...unknown],
    unfinished: issuesOf(possible.filter(isUnfinished)),
    resolved,
    resolutions: commonResolutions(able, to),
    questions: questions.filter(({ issues }) => issues.length > 0),
  };
}

export function SeveralStatusPicker(props: SeveralProps) {
  const account = useAccount();
  const { ticked, anchor, onClose } = props;
  const [chosen, setChosen] = useState<Chosen>();
  const [opened, setOpened] = useState<Saved>();
  const [note, setNote] = useState<string>();
  const drafts = use(DraftsContext);
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  const save = useSaveStatus(ticked);
  const loaded = useChoices(async () => {
    const { saved, reason } = await loadSaved(account, ticked);
    const { rows, gone, transitions } = saved;
    if (transitions.size === 0) {
      throw reason ?? "The possible statuses of these issues are not loaded yet.";
    }
    const unknown = rows.filter(({ id }) => !transitions.has(id));
    setOpened(saved);
    setNote(sentences(goneText(gone), notLoadedText(unknown), reason));
    return statusChoices(saved);
  });

  async function choose(to: Status, opened: Saved, isOpen: () => boolean) {
    const { plan, reason } = await completePlan(account, ticked, to, opened);
    const next = await withQuestions(account, plan, to, drafts);
    if (next.able.length === 0) throw sentences(unableText(next), reason) ?? "Nothing to change.";
    if (!isOpen()) return;
    // The picker can have said that some cannot, and now they can.
    const unable = [...unableIn(next), ...unableIn(planFor(to.id, opened))];
    const isSimple = next.resolutions.length + next.questions.length + unable.length === 0;
    if (isSimple) return save(next, { fields: [] });
    setChosen(next);
    return "stay";
  }

  if (chosen) return <StatusQuestions {...props} chosen={chosen} />;
  return (
    <Picker
      label={`Change status of ${issuesText(opened?.rows.length ?? ticked.issues.length)}`}
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error ?? error}
      note={note}
      empty="Jira allows no other status for these issues"
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(to) => opened && run((isOpen) => choose(to, opened, isOpen))}
      onClose={onClose}
    />
  );
}

/** Every issue only gets what Jira asks for in its case. */
function useSaveStatus(ticked: Ticked) {
  const saveAll = useSaveAll(ticked);
  return ({ able, questions, to }: Chosen, { fields, resolution }: Filled) =>
    saveAll(
      able.map((way) => {
        const { issue, kept } = way;
        const own = questions.flatMap(({ field: { id, name, type }, issues }) => {
          const value = issues.includes(issue) && valueOf(fields, id);
          return value ? [{ id, name, type, value }] : [];
        });
        const value: NewStatus = {
          ...to,
          ...(way.transition.resolutions.length > 0 && { resolution: kept ?? resolution }),
          ...(own.length > 0 && { fields: own }),
        };
        return {
          id: issue.id,
          edit: { field: "status", value },
          before: {
            field: "status",
            value: { ...issue.status, ...(kept && { resolution: kept }) },
          },
        };
      }),
    );
}

/** Asks for everything once, and says which issues stay as they are. */
function StatusQuestions({ ticked, anchor, onClose, chosen }: SeveralProps & { chosen: Chosen }) {
  const account = useAccount();
  const { able, to, resolutions, questions } = chosen;
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  const save = useSaveStatus(ticked);
  const [filled, setFilled] = useState<Filled>({ fields: [] });
  const unable = unableIn(chosen);
  if (resolutions.length > 0 && questions.length + unable.length === 0) {
    return (
      <ResolutionPicker
        label={`Resolution for ${issuesText(able.filter(asksForResolution).length)} in ${to.name}`}
        anchor={anchor}
        resolutions={resolutions}
        error={error}
        isBusy={isBusy}
        onQuery={clearError}
        onChoose={(resolution) => run(() => save(chosen, { fields: [], resolution }))}
        onClose={onClose}
      />
    );
  }
  const title = `Change ${issuesText(able.length)} to ${to.name}`;
  return (
    <AnswerForm
      label={title}
      title={title}
      resolutions={resolutions}
      required={questions.map((question) => labelled(question, questions))}
      optional={[]}
      filled={filled}
      onChange={setFilled}
      people={peopleOfAll(
        account,
        questions.flatMap(({ issues }) => issues),
      )}
      optionsOf={({ id }) =>
        optionsOfAll(
          account,
          questions.find(({ field }) => field.id === id)!,
        )
      }
      error={error}
      isBusy={isBusy}
      onSave={(answers) => void run(() => save(chosen, answers))}
      onClose={onClose}
    >
      {unable.length > 0 && (
        <p>
          {issuesText(unable.length)} {unable.length === 1 ? "stays as it is" : "stay as they are"}.{" "}
          {unableText(chosen, allKeysOf)}
        </p>
      )}
    </AnswerForm>
  );
}

/** Two projects can have different fields with the same name. */
function labelled({ field, issues }: Question, all: Question[]): FormField {
  const isUnique = all.filter(({ field: { name } }) => name === field.name).length === 1;
  return isUnique ? field : { ...field, name: `${field.name} (${projectsText(issues)})` };
}

/** Only what fits for each of the issues. */
function optionsOfAll(account: string, { issues, field }: Question): OptionSource {
  const sources = onePerType(issues).map(({ id }) => optionsOf(account, id, field));
  return {
    known: async () => {
      const lists = await Promise.all(sources.map(({ known }) => known()));
      return lists.every((list) => list !== null) ? inAll(lists) : null;
    },
    find: async (query) => inAll(await Promise.all(sources.map(({ find }) => find(query)))),
  };
}

function peopleOfAll(account: string, issues: Issue[]): People {
  const samples = onePerProject(issues);
  const sources = samples.map(({ id }) => peopleOf(account, id));
  return {
    scope: idsOf(samples).join(" "),
    saved: async () => inAll(await Promise.all(sources.map(({ saved }) => saved()))),
    find: async (query) => inAll(await Promise.all(sources.map(({ find }) => find(query)))),
  };
}
