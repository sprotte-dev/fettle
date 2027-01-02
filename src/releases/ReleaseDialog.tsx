import { useState, type FormEvent, type ReactNode } from "react";
import {
  changeRelease,
  countUnresolved,
  createRelease,
  deleteRelease,
  type NewRelease,
  type ProjectChoice,
  type Release,
} from "../backend";
import { DayPicker } from "../shared/DayPicker";
import { longDay, toDay } from "../shared/dates";
import { describe, PickerButton } from "../shared/FormFields";
import { isSameName } from "../shared/NameDialog";
import { Picker } from "../shared/Picker";
import { useChoosing } from "../shared/pickers";
import { Popover } from "../shared/Popover";
import { Problem } from "../shared/Problem";
import { useAccount, useSaved } from "../shared/saved";
import type { ReleaseTask } from "./actions";
import { AddIssues } from "./AddIssues";
import { MoveIssues } from "./MoveIssues";
import { targetsFor } from "./release";
import "../shared/Sheet.css";
import "./releases.css";

interface Props {
  task: ReleaseTask;
  project: ProjectChoice | undefined;
  onDone: (text: string) => void;
  onClose: () => void;
}

export function ReleaseDialog({ task, project, ...rest }: Props) {
  const props = { ...rest, releases: project?.releases ?? [] };
  switch (task.kind) {
    case "create":
      return <EditDialog projectId={task.projectId} {...props} />;
    case "addIssues":
      return <AddIssues {...task} project={project} onFail={rest.onDone} onClose={rest.onClose} />;
    case "moveIssues":
      return <MoveIssues {...task} {...rest} project={project} />;
    case "edit":
      return <EditDialog projectId={task.release.projectId} release={task.release} {...props} />;
    case "finish":
      return <FinishDialog release={task.release} {...props} />;
    case "delete":
      return <DeleteDialog release={task.release} {...props} />;
  }
}

interface Part extends Omit<Props, "task" | "project"> {
  /** All of the project. */
  releases: Release[];
}

interface SheetProps {
  title: string;
  /** Says what happens, like "Release". */
  action: string;
  /** Whether something is still missing. */
  isBlocked?: boolean;
  /** Why it cannot be done. Without it, `onSave` runs. */
  check?: () => string | undefined;
  /** The dialog shows why it has failed. */
  onSave: () => Promise<void>;
  onClose: () => void;
  children: (isBusy: boolean) => ReactNode;
}

/** Stays open until Jira has agreed. */
function Sheet({ title, action, isBlocked, check, onSave, onClose, children }: SheetProps) {
  const { error, isBusy, run, setError } = useChoosing(onClose);

  function save(event: FormEvent) {
    event.preventDefault();
    if (isBusy || isBlocked) return;
    const problem = check?.();
    if (problem === undefined) void run(onSave);
    else setError(problem);
  }

  return (
    <Popover
      label={title}
      className="sheet release-sheet"
      isForm
      onClose={() => !isBusy && onClose()}
    >
      <form className="question" onSubmit={save}>
        <h1>{title}</h1>
        {children(isBusy)}
        <Problem text={error} />
        <div className="buttons">
          <button type="button" disabled={isBusy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" aria-disabled={isBusy || isBlocked}>
            {action}
          </button>
        </div>
      </form>
    </Popover>
  );
}

interface AnswerProps {
  name: string;
  value: string | undefined;
  isLocked: boolean;
  picker: (anchor: Element, close: () => void) => ReactNode;
}

function Answer({ name, value, isLocked, picker }: AnswerProps) {
  const [anchor, setAnchor] = useState<Element>();
  return (
    <div className="answer">
      <span className="muted">{name}</span>
      <PickerButton
        className={value && "set"}
        aria-label={describe(name, value, false)}
        isLocked={isLocked}
        onOpen={setAnchor}
      >
        {value ?? "Choose"}
      </PickerButton>
      {anchor && picker(anchor, () => setAnchor(undefined))}
    </div>
  );
}

interface DayFieldProps {
  name: string;
  value: string | null;
  isRequired?: boolean;
  isLocked: boolean;
  onChange: (day: string | null) => void;
}

const DayField = ({ name, value, isRequired, isLocked, onChange }: DayFieldProps) => (
  <Answer
    name={name}
    value={value === null ? undefined : longDay(value)}
    isLocked={isLocked}
    picker={(anchor, close) => (
      <DayPicker
        label={name}
        name={name.toLowerCase()}
        value={value}
        isRequired={isRequired}
        anchor={anchor}
        onChoose={(day) => {
          onChange(day);
          close();
        }}
        onClose={close}
      />
    )}
  />
);

interface TargetFieldProps {
  name: string;
  /** What happens without another release. */
  stay: string;
  targets: Release[];
  value: Release | undefined;
  isLocked: boolean;
  onChange: (release: Release | undefined) => void;
}

/** Asks where issues go. */
function TargetField({ name, stay, targets, value, isLocked, onChange }: TargetFieldProps) {
  const text = (release: Release | undefined) => (release ? `Move to ${release.name}` : stay);
  return (
    <Answer
      name={name}
      value={text(value)}
      isLocked={isLocked}
      picker={(anchor, close) => (
        <Picker
          label={name}
          anchor={anchor}
          choices={[undefined, ...targets].map((release) => ({
            id: release?.id ?? "",
            label: text(release),
            isChosen: release?.id === value?.id,
            value: release,
          }))}
          empty=""
          onChoose={(release) => {
            onChange(release);
            close();
          }}
          onClose={close}
        />
      )}
    />
  );
}

/** The release that gets the issues. Someone else can finish or delete it meanwhile. */
function useTarget(release: Release, releases: Release[]) {
  const [target, setTarget] = useState<Release>();
  const targets = targetsFor(release, releases);
  const isGone = target && !targets.some(({ id }) => id === target.id);
  const check = () =>
    isGone ? `${target.name} is not planned any more. Choose again.` : undefined;
  return { target, setTarget, targets, check };
}

interface EditProps extends Part {
  projectId: string;
  /** Missing for a new one. */
  release?: Release;
}

function EditDialog({ projectId, release, releases, onDone, onClose }: EditProps) {
  const account = useAccount();
  // A sync can bring in what someone else changes meanwhile, which must stay.
  const [before] = useState<NewRelease>(
    () => release ?? { name: "", description: "", start: null, date: null },
  );
  const [entered, setEntered] = useState<NewRelease>(before);
  const { description, start, date } = entered;
  const name = entered.name.trim();
  const change = (change: Partial<NewRelease>) => setEntered({ ...entered, ...change });

  function check() {
    const isTaken = releases.some(
      (other) => other.id !== release?.id && isSameName(other.name, name),
    );
    if (isTaken) return "This project already has a release with this name.";
    if (start !== null && date !== null && start > date) {
      return "The release date is before the start date.";
    }
  }

  async function save() {
    if (!release) {
      await createRelease(account, projectId, { name, description, start, date });
      return onDone(`Created ${name}`);
    }
    const change = {
      ...(name !== before.name && { name }),
      ...(description !== before.description && { description }),
      ...(start !== before.start && { start }),
      ...(date !== before.date && { date }),
    };
    if (Object.keys(change).length > 0) await changeRelease(account, release.id, change);
  }

  return (
    <Sheet
      title={release ? `Edit ${release.name}` : "New release"}
      action={release ? "Save" : "Create"}
      isBlocked={!name}
      check={check}
      onSave={save}
      onClose={onClose}
    >
      {(isBusy) => (
        <>
          <div className="field">
            <label htmlFor="release-name">Name</label>
            <input
              id="release-name"
              autoComplete="off"
              spellCheck={false}
              maxLength={255}
              readOnly={isBusy}
              value={entered.name}
              onChange={(event) => change({ name: event.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="release-description">Description</label>
            <textarea
              id="release-description"
              rows={3}
              readOnly={isBusy}
              value={description}
              onChange={(event) => change({ description: event.target.value })}
            />
          </div>
          <DayField
            name="Start date"
            value={start}
            isLocked={isBusy}
            onChange={(start) => change({ start })}
          />
          <DayField
            name="Release date"
            value={date}
            isLocked={isBusy}
            onChange={(date) => change({ date })}
          />
        </>
      )}
    </Sheet>
  );
}

function FinishDialog({ release, releases, onDone, onClose }: Part & { release: Release }) {
  const { id, name } = release;
  const account = useAccount();
  const [date, setDate] = useState(() => toDay(new Date()));
  const { target, setTarget, targets, check } = useTarget(release, releases);
  const { value: count, error } = useSaved({
    key: id,
    read: () => countUnresolved(account, id),
    isAffected: ({ lists }) => lists.some((list) => list.kind === "release" && list.id === id),
  });
  const isOne = count === 1;
  return (
    <Sheet
      title={`Release ${name}`}
      action="Release"
      // Nobody should learn about them afterwards. After an error, `count` can be an old one.
      isBlocked={count === undefined || error !== undefined}
      check={check}
      onSave={async () => {
        await changeRelease(account, id, { isReleased: true, date, moveOpenTo: target?.id });
        onDone(
          target
            ? `${name} is released. Its open issues are in ${target.name}`
            : `${name} is released`,
        );
      }}
      onClose={onClose}
    >
      {(isBusy) => (
        <>
          <DayField
            name="Release date"
            value={date}
            isRequired
            isLocked={isBusy}
            onChange={(day) => day && setDate(day)}
          />
          <Problem text={error} />
          {error === undefined && (
            <p className={count ? undefined : "muted"} role="status">
              {count === undefined
                ? "Looking for unresolved issues"
                : count === 0
                  ? "All issues are resolved."
                  : `${count.toLocaleString("en")} ${isOne ? "issue is" : "issues are"} not resolved yet.`}
            </p>
          )}
          {(target || (!!count && targets.length > 0)) && (
            <TargetField
              name={isOne ? "This issue" : "These issues"}
              stay={`Stay in ${name}`}
              targets={targets}
              value={target}
              isLocked={isBusy}
              onChange={setTarget}
            />
          )}
        </>
      )}
    </Sheet>
  );
}

function DeleteDialog({ release, releases, onDone, onClose }: Part & { release: Release }) {
  const { id, name } = release;
  const account = useAccount();
  const { target, setTarget, targets, check } = useTarget(release, releases);
  return (
    <Sheet
      title={`Delete ${name}?`}
      action="Delete"
      check={check}
      onSave={async () => {
        await deleteRelease(account, id, target?.id);
        onDone(`Deleted ${name}`);
      }}
      onClose={onClose}
    >
      {(isBusy) => (
        <>
          <p>
            Jira removes it for everyone, also where it is an affected version. Its issues stay.
            {!release.isArchived && " To keep it out of the way instead, archive it."}
          </p>
          {(target || targets.length > 0) && (
            <TargetField
              name="Its issues"
              stay="Leave without this release"
              targets={targets}
              value={target}
              isLocked={isBusy}
              onChange={setTarget}
            />
          )}
        </>
      )}
    </Sheet>
  );
}
