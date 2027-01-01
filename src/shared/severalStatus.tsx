// Changes the status of several issues. Jira decides for each of them what is possible and what it
// asks for, so the user sees in advance for how many it works.
import { useState } from "react";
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
import { valueIn } from "./listFields";
import { Picker } from "./Picker";
import { useChoices, useChoosing } from "./pickers";
import {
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
}

/** What a status would mean for the issues that do not have it yet. */
interface Plan {
  able: Way[];
  /** Possible, but nobody knows yet what Jira asks for. */
  unsure: Way[];
  /** Jira does not allow it. */
  refused: Issue[];
  /** Jira asks for something that Fettle cannot fill in. */
  onlyInJira: Issue[];
  notLoaded: Issue[];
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

async function readSaved(ticked: Ticked): Promise<Saved> {
  const { rows, gone } = await readRows(ticked);
  const changes = await transitionsOf(idsOf(rows));
  const transitions = new Map(
    changes.flatMap(({ issueId, transitions }) =>
      transitions ? [[issueId, transitions] as const] : [],
    ),
  );
  return { rows, gone, transitions };
}

/** Asks Jira for what is missing. Without an answer, the other issues can still change. */
async function loadSaved(ticked: Ticked) {
  const saved = await readSaved(ticked);
  const unknown = saved.rows.filter(({ id }) => !saved.transitions.has(id));
  if (unknown.length === 0) return { saved };
  try {
    await loadTransitions(idsOf(unknown));
  } catch (error) {
    return { saved, reason: String(error) };
  }
  return { saved: await readSaved(ticked) };
}

function planFor(statusId: string, { rows, transitions }: Saved): Plan {
  const plan: Plan = { able: [], unsure: [], refused: [], onlyInJira: [], notLoaded: [] };
  for (const issue of rows) {
    if (issue.status.id === statusId) continue;
    const ways = transitions.get(issue.id);
    const transition = ways?.find(({ to }) => to.id === statusId);
    if (!ways) plan.notLoaded.push(issue);
    else if (!transition) plan.refused.push(issue);
    else if (transition.needsInput) plan.onlyInJira.push(issue);
    else (transition.hasUnknownForm ? plan.unsure : plan.able).push({ issue, transition });
  }
  return plan;
}

const unableIn = ({ refused, onlyInJira, notLoaded }: Plan) => [
  ...refused,
  ...onlyInJira,
  ...notLoaded,
];

const unableText = ({ refused, onlyInJira, notLoaded }: Plan) =>
  sentences(
    refused.length > 0 && `Jira does not allow it for ${keysOf(refused)}.`,
    onlyInJira.length > 0 && `Jira asks for more than Fettle can fill in: ${keysOf(onlyInJira)}.`,
    notLoadedText(notLoaded),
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
    const able = [...plan.able, ...plan.unsure].map(({ issue }) => issue);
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

/** Loads one issue for each form of the status that is not known yet. */
async function completePlan(ticked: Ticked, { id }: Status) {
  const { found, reason } = await loadSamples(
    () => readSaved(ticked),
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
  const notLoaded = [...plan.notLoaded, ...unsure.map(({ issue }) => issue)];
  return { plan: { ...plan, unsure: [], notLoaded }, reason };
}

/** Those without a value in the field. Jira keeps what the others have. */
async function withoutValue(issues: Issue[], fieldId: string) {
  const isKnown = (issue: Issue) => valueIn(issue, fieldId) !== undefined;
  const rows = await readIssueRows(idsOf(issues), fieldId);
  const unknown = rows.filter((issue) => !isKnown(issue));
  // Without an answer, the user fills it in for these as well. If one of them does have a value, the
  // change is refused instead of replacing it.
  const found =
    unknown.length > 0 ? await findIssueRows(idsOf(unknown), fieldId).catch(() => []) : [];
  const filled = new Set(
    [...rows, ...found].filter((issue) => valueIn(issue, fieldId)).map(({ id }) => id),
  );
  return issues.filter(({ id }) => !filled.has(id));
}

function commonResolutions({ able }: Plan, to: Status) {
  const asking = able.map(({ transition }) => transition.resolutions).filter((all) => all.length);
  const resolutions = inAll(asking);
  if (asking.length > 0 && resolutions.length === 0) {
    throw `These issues have no resolution for ${to.name} in common. Change them separately.`;
  }
  return resolutions;
}

async function questionsFor({ able }: Plan): Promise<Question[]> {
  const asked = new Map<string, Question>();
  for (const { issue, transition } of able) {
    for (const field of transition.fields) {
      const issues = asked.get(field.id)?.issues ?? [];
      asked.set(field.id, { field, issues: [...issues, issue] });
    }
  }
  const questions = await Promise.all(
    [...asked.values()].map(async ({ field, issues }) => ({
      field,
      issues: await withoutValue(issues, field.id),
    })),
  );
  return questions.filter(({ issues }) => issues.length > 0);
}

export function SeveralStatusPicker(props: SeveralProps) {
  const { ticked, anchor, onClose } = props;
  const [chosen, setChosen] = useState<Chosen>();
  const [count, setCount] = useState(ticked.issues.length);
  const [note, setNote] = useState<string>();
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  const save = useSaveStatus(ticked);
  const loaded = useChoices(async () => {
    const { saved, reason } = await loadSaved(ticked);
    const { rows, gone, transitions } = saved;
    if (transitions.size === 0) {
      throw reason ?? "The possible statuses of these issues are not loaded yet.";
    }
    const unknown = rows.filter(({ id }) => !transitions.has(id));
    setCount(rows.length);
    setNote(sentences(goneText(gone), notLoadedText(unknown), reason));
    return statusChoices(saved);
  });

  async function choose(to: Status, isOpen: () => boolean) {
    const { plan, reason } = await completePlan(ticked, to);
    if (plan.able.length === 0) throw sentences(unableText(plan), reason) ?? "Nothing to change.";
    const resolutions = commonResolutions(plan, to);
    const questions = await questionsFor(plan);
    if (!isOpen()) return;
    const next = { ...plan, to, resolutions, questions };
    const isSimple = resolutions.length + questions.length + unableIn(plan).length === 0;
    if (isSimple) return save(next, { fields: [] });
    setChosen(next);
    return "stay";
  }

  if (chosen) return <StatusQuestions {...props} chosen={chosen} />;
  return (
    <Picker
      label={`Change status of ${issuesText(count)}`}
      anchor={anchor}
      choices={loaded.choices}
      error={loaded.error ?? error}
      note={note}
      empty="Jira allows no other status for these issues"
      onQuery={clearError}
      isBusy={isBusy}
      onChoose={(to) => run((isOpen) => choose(to, isOpen))}
      onClose={onClose}
    />
  );
}

/** Every issue only gets what Jira asks for in its case. */
function useSaveStatus(ticked: Ticked) {
  const saveAll = useSaveAll(ticked);
  return ({ able, questions, to }: Chosen, { fields, resolution }: Filled) =>
    saveAll(
      able.map(({ issue, transition }) => {
        const own = fields.filter(({ id }) =>
          questions.some(({ field, issues }) => field.id === id && issues.includes(issue)),
        );
        const value: NewStatus = {
          ...to,
          ...(transition.resolutions.length > 0 && { resolution }),
          ...(own.length > 0 && { fields: own }),
        };
        return {
          id: issue.id,
          edit: { field: "status", value },
          before: { field: "status", value: issue.status },
        };
      }),
    );
}

/** Asks for everything once, and says which issues stay as they are. */
function StatusQuestions({ ticked, anchor, onClose, chosen }: SeveralProps & { chosen: Chosen }) {
  const { able, to, resolutions, questions } = chosen;
  const { error, isBusy, run, clearError } = useChoosing(onClose);
  const save = useSaveStatus(ticked);
  const [filled, setFilled] = useState<Filled>({ fields: [] });
  const unable = unableIn(chosen);
  if (questions.length + unable.length === 0) {
    return (
      <ResolutionPicker
        label={`Resolution for ${issuesText(able.length)} in ${to.name}`}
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
      required={questions.map(({ field }) => field)}
      optional={[]}
      filled={filled}
      onChange={setFilled}
      people={peopleOfAll(questions.flatMap(({ issues }) => issues))}
      optionsOf={({ id }) => optionsOfAll(questions.find(({ field }) => field.id === id)!)}
      error={error}
      isBusy={isBusy}
      onSave={(answers) => void run(() => save(chosen, answers))}
      onClose={onClose}
    >
      {unable.length > 0 && (
        <p>
          {issuesText(unable.length)} {unable.length === 1 ? "stays as it is" : "stay as they are"}.{" "}
          {unableText(chosen)}
        </p>
      )}
    </AnswerForm>
  );
}

/** Only what fits for each of the issues. */
function optionsOfAll({ issues, field }: Question): OptionSource {
  const sources = onePerType(issues).map(({ id }) => optionsOf(id, field));
  return {
    known: async () => {
      const lists = await Promise.all(sources.map(({ known }) => known()));
      return lists.every((list) => list !== null) ? inAll(lists) : null;
    },
    find: async (query) => inAll(await Promise.all(sources.map(({ find }) => find(query)))),
  };
}

function peopleOfAll(issues: Issue[]): People {
  const samples = onePerProject(issues);
  const sources = samples.map(({ id }) => peopleOf(id));
  return {
    scope: idsOf(samples).join(" "),
    saved: async () => inAll(await Promise.all(sources.map(({ saved }) => saved()))),
    find: async (query) => inAll(await Promise.all(sources.map(({ find }) => find(query)))),
  };
}
