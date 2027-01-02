// The new issue the user is working on. It survives closing the dialog and the app, and is never
// sent twice.
import { createContext } from "react";
import {
  createIssue,
  findCreatedIssue,
  forgetAttempt,
  saveNewIssue,
  unfinishedIssue,
  type Choice,
  type Creation,
  type Field,
  type FieldValue,
  type FilledField,
  type Kind,
  type NewIssue,
  type Parent,
  type Person,
  type Priority,
  type Project,
} from "../backend";
import { isBlank } from "../editor/document";
import { waitingPictures } from "../editor/pictures";
import { uniqueName } from "../issue/uploads";
import { valueOf, withValue } from "../shared/filled";
import { createListeners } from "../shared/listeners";
import { toDocument } from "../shared/plainText";
import type { AdfNode } from "../shared/RichText";

/** How long typing has to stop before it is saved. */
const PAUSE = 300;

export interface Draft {
  project: Project | null;
  /** What the user has chosen. Until then, Fettle proposes one. */
  kind: Kind | null;
  summary: string;
  description: AdfNode | null;
  assignee: Person | null;
  priority: Priority | null;
  labels: string[];
  /** Its type decides which types the new issue can have. */
  parent: (Parent & { kind: Kind | null }) | null;
  /** The one that Fettle proposes as fix version, like a default value of Jira. */
  release: Choice | null;
  /** Everything else, also what the chosen type does not have. */
  fields: FilledField[];
  /** Those whose default value the user has removed. */
  emptied: Field[];
}

interface State {
  /** `undefined` until it is read, `null` when there is none. */
  draft?: Draft | null;
  /**
   * Only "editing" allows changes. "unknown" means that the response got lost, so Jira may have the
   * issue.
   */
  phase: "editing" | "sending" | "unknown" | "looking";
  /** Jira was asked for the lost issue and does not show it. */
  isMissing?: boolean;
  /** Why the issue could not be created or found. */
  problem?: string;
  /** The same for single fields, by their name in Jira. */
  problems: Record<string, string>;
  /** Why the draft could not be read, or is only here and not in the database. */
  storageError?: string;
}

/** Whether there is anything the user would miss. */
export const hasContent = (draft: Draft | null | undefined) =>
  Boolean(
    draft &&
    (draft.summary.trim() ||
      !isBlank(draft.description) ||
      draft.labels.length ||
      draft.assignee ||
      draft.priority ||
      draft.fields.length ||
      draft.emptied.length),
  );

export const blank = (
  project: Project | null,
  parent: Draft["parent"] = null,
  release: Draft["release"] = null,
): Draft => ({
  project,
  kind: null,
  summary: "",
  description: null,
  assignee: null,
  priority: null,
  labels: [],
  parent,
  release,
  fields: [],
  emptied: [],
});

const DESCRIPTION: Field = { id: "description", name: "Description", type: "longText" };

export const isIn = (fields: Field[], id: string) => fields.some((field) => field.id === id);

const withEmptied = (emptied: Field[], { id, name, type }: Field, isEmptied: boolean): Field[] => [
  ...emptied.filter((other) => other.id !== id),
  ...(isEmptied ? [{ id, name, type }] : []),
];

/** Older versions saved the description as plain text and knew less about an issue. */
function restore(saved: unknown): Draft | null {
  if (!saved) return null;
  // oxlint-disable-next-line typescript/no-useless-default-assignment
  const { description, release = null, fields = [], emptied = [], ...draft } = saved as Draft;
  return {
    ...draft,
    description: typeof description === "string" ? toDocument(description) : description,
    release,
    fields,
    emptied,
  };
}

/** Knows the latest input at once and brings it to the database shortly after, like `Drafts`. */
export class NewIssueStore {
  private state: State = { phase: "editing", problems: {} };
  private readonly listeners = createListeners();
  /** Whose issue it is. Everything is saved for this account, also after a switch to another. */
  private account = "";
  private isSaved = true;
  /** The database may still have the last attempt, which must not get mixed up with the next issue. */
  private isAttemptOver = false;
  private timer?: number;
  private reading?: Promise<void>;
  private saving = Promise.resolve();
  private sending?: Promise<unknown>;
  /**
   * The pictures of the description by their name in it, until there is an issue that they can be
   * attached to. They are only here, so they do not outlive the app.
   */
  readonly pictures = new Map<string, File>();
  /**
   * The description of the issue that Jira may have, with its pictures. `null` when it was left out.
   * The form can have changed by the time the issue is found. Missing after a restart.
   */
  sentText?: Draft["description"];

  readonly subscribe = this.listeners.subscribe;

  read = () => this.state;

  /** Reads what is left from an earlier start of the app. Tries again if it failed the last time. */
  load() {
    this.reading ??= unfinishedIssue().then(
      ({ account, draft, attempt }) => {
        this.account = account;
        this.show({
          draft: restore(draft),
          phase: attempt ? "unknown" : "editing",
          storageError: undefined,
        });
      },
      (error) => {
        this.reading = undefined;
        this.show({ storageError: String(error) });
      },
    );
    return this.reading;
  }

  /** Begins a new issue, unless there is an unfinished one. */
  async begin(draft: Draft) {
    await this.load();
    if (this.state.draft === undefined || this.state.phase !== "editing") return;
    if (!hasContent(this.state.draft)) this.show({ draft, problem: undefined, problems: {} });
  }

  /** `changed` are the fields whose problems are out of date now. */
  change(change: Partial<Draft>, changed = Object.keys(change)) {
    const { draft, phase, problems } = this.state;
    if (!draft || phase !== "editing") return;
    const left = Object.entries(problems).filter(([field]) => !changed.includes(field));
    this.isSaved = false;
    this.show({
      draft: { ...draft, ...change },
      problem: undefined,
      problems: Object.fromEntries(left),
    });
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.save(), PAUSE);
  }

  /**
   * Changes one of the `fields`. `update` gets its value, and `null` empties it. Until the user
   * changes it, the field has its default value.
   */
  changeField(
    field: Field,
    update: (value: FieldValue | undefined) => FieldValue | null,
    byDefault?: FieldValue,
  ) {
    const { fields, emptied } = this.state.draft ?? blank(null);
    const before = isIn(emptied, field.id) ? undefined : byDefault;
    const value = update(valueOf(fields, field.id) ?? before);
    this.change(
      {
        fields: withValue(fields, field, value),
        emptied: withEmptied(emptied, field, !value && byDefault !== undefined),
      },
      [field.id],
    );
  }

  changeDescription(description: AdfNode | null, byDefault?: FieldValue) {
    const { emptied } = this.state.draft ?? blank(null);
    const isEmptied = !description && byDefault !== undefined;
    this.change({ description, emptied: withEmptied(emptied, DESCRIPTION, isEmptied) });
  }

  /** Keeps a picture and returns its name, by which the description finds it again. */
  addPicture(file: File) {
    const name = uniqueName(file);
    this.pictures.set(name, file);
    return name;
  }

  /** What has to be different before the issue can be sent. */
  complain(problems: Record<string, string>) {
    this.show({ problem: undefined, problems });
  }

  /**
   * Sends the issue. Returns nothing when it could not be sent, or when it is on its way already,
   * also from a dialog that was closed meanwhile. `isAgain` is for an issue that Jira may have.
   */
  async create(issue: NewIssue, isAgain = false) {
    const { phase, draft } = this.state;
    if (!draft || phase !== (isAgain ? "unknown" : "editing")) return;
    this.show({ phase: isAgain ? "looking" : "sending", problem: undefined, problems: {} });
    return this.track(async () => {
      await this.save();
      if (this.isAttemptOver) throw this.state.storageError;
      // The backend saves this snapshot with the attempt, even if the autosave failed.
      const creation = await createIssue(this.account, issue, isAgain, draft);
      this.isSaved = true;
      if (this.state.storageError !== undefined) this.show({ storageError: undefined });
      return creation;
    });
  }

  async look() {
    if (this.state.phase !== "unknown") return;
    this.show({ phase: "looking", problem: undefined });
    return this.track(() => findCreatedIssue(this.account));
  }

  /** Jira has the issue. */
  finish() {
    this.isAttemptOver = true;
    this.empty();
  }

  async discard() {
    const { phase } = this.state;
    if (phase === "sending" || phase === "looking") return;
    try {
      if (phase === "unknown") await forgetAttempt(this.account);
      this.empty();
    } catch (error) {
      this.show({ problem: String(error) });
    }
  }

  /** Saves what still waits for a pause. */
  async flush() {
    // Creation saves or removes the draft. Only retry a failed autosave once we know the outcome.
    if (this.sending) await this.sending;
    await this.save();
    // Creation may also have started while we were saving.
    await this.sending;
    await this.saving;
  }

  /** Like `flush`, but rejects when the issue is still only in this window. */
  async flushAll() {
    await this.flush();
    if (!this.isSaved) {
      throw `The unfinished issue could not be saved: ${this.state.storageError}`;
    }
    const names = waitingPictures(this.state.draft?.description ?? null);
    if (names.some((name) => this.pictures.has(name))) {
      throw "The pictures of your unfinished issue would get lost. Create or discard it first.";
    }
  }

  private empty() {
    this.isSaved = false;
    this.pictures.clear();
    this.sentText = undefined;
    this.show({
      draft: null,
      phase: "editing",
      isMissing: false,
      problem: undefined,
      problems: {},
    });
    void this.save();
  }

  /** Shows what became of the issue. After success, everything stays locked until `finish`. */
  private async track(work: () => Promise<Creation | null>) {
    const working = work();
    this.sending = working.catch(() => {});
    try {
      const creation = await working;
      if (creation === null) this.show({ phase: "unknown", isMissing: true });
      else if (creation.result === "unknown") {
        this.show({ phase: "unknown", isMissing: false, problem: creation.reason });
      } else if (creation.result === "refused") {
        this.show({ phase: "editing", problem: creation.reason, problems: creation.fields });
      }
      return creation ?? undefined;
    } catch (error) {
      // The database knows best whether an attempt is still open.
      const isOpen =
        this.state.phase === "looking" ||
        (!this.isAttemptOver &&
          (await unfinishedIssue().then(
            ({ account, attempt }) => account === this.account && attempt !== null,
            () => false,
          )));
      this.show({ phase: isOpen ? "unknown" : "editing", problem: String(error) });
    } finally {
      this.sending = undefined;
    }
  }

  private save() {
    clearTimeout(this.timer);
    const { draft } = this.state;
    if (this.isSaved || draft === undefined) return this.saving;
    this.isSaved = true;
    // One after the other, because the backend can overtake itself.
    const saving = this.saving.then(async () => {
      let storageError: string | undefined;
      try {
        if (this.isAttemptOver) await forgetAttempt(this.account);
        this.isAttemptOver = false;
        await saveNewIssue(this.account, hasContent(draft) ? draft : null);
      } catch (error) {
        storageError = String(error);
      }
      if (this.saving !== saving) return;
      if (storageError !== undefined) this.isSaved = false;
      if (storageError !== this.state.storageError) this.show({ storageError });
    });
    this.saving = saving;
    return saving;
  }

  private show(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    this.listeners.notify();
  }
}

export const NewIssueContext = createContext(new NewIssueStore());
