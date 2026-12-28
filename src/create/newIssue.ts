// The new issue the user is working on. It survives closing the dialog and the app, and is never
// sent twice.
import { createContext } from "react";
import {
  createIssue,
  findCreatedIssue,
  forgetAttempt,
  saveNewIssue,
  unfinishedIssue,
  type Creation,
  type Kind,
  type NewIssue,
  type Parent,
  type Person,
  type Priority,
  type Project,
} from "../backend";
import { isBlank } from "../editor/document";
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
        draft.priority),
  );

export const blank = (project: Project | null, parent: Draft["parent"] = null): Draft => ({
  project,
  kind: null,
  summary: "",
  description: null,
  assignee: null,
  priority: null,
  labels: [],
  parent,
});

/** Older versions saved the description as plain text. */
function restore(saved: unknown) {
  const draft = saved as Draft | null;
  return draft && typeof draft.description === "string"
    ? { ...draft, description: toDocument(draft.description) }
    : draft;
}

/** Knows the latest input at once and brings it to the database shortly after, like `Drafts`. */
export class NewIssueStore {
  private state: State = { phase: "editing", problems: {} };
  private readonly listeners = new Set<() => void>();
  /** Whose issue it is. Everything is saved for this account, also after a switch to another. */
  private account = "";
  private isSaved = true;
  /** The database may still have the last attempt, which must not get mixed up with the next issue. */
  private isAttemptOver = false;
  private timer?: number;
  private reading?: Promise<void>;
  private saving = Promise.resolve();
  private sending?: Promise<unknown>;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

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

  change(change: Partial<Draft>) {
    const { draft, phase, problems } = this.state;
    if (!draft || phase !== "editing") return;
    const left = Object.entries(problems).filter(([field]) => !(field in change));
    this.isSaved = false;
    this.show({
      draft: { ...draft, ...change },
      problem: undefined,
      problems: Object.fromEntries(left),
    });
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.save(), PAUSE);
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
    if (this.state.phase !== (isAgain ? "unknown" : "editing")) return;
    this.show({ phase: isAgain ? "looking" : "sending", problem: undefined, problems: {} });
    return this.track(async () => {
      await this.save();
      if (this.isAttemptOver) throw this.state.storageError;
      return createIssue(this.account, issue, isAgain);
    });
  }

  /** Looks for the issue after a lost response. */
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

  /** Throws away what the user has typed. */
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
    await this.save();
    await this.sending;
    await this.saving;
  }

  /** Like `flush`, but rejects when the issue is still only in this window. */
  async flushAll() {
    await this.flush();
    if (!this.isSaved) {
      throw `The unfinished issue could not be saved: ${this.state.storageError}`;
    }
  }

  private empty() {
    this.isSaved = false;
    this.show({ draft: null, phase: "editing", isMissing: false, problem: undefined, problems: {} });
    this.save();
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
    this.saving = this.saving.then(async () => {
      let storageError: string | undefined;
      try {
        if (this.isAttemptOver) await forgetAttempt(this.account);
        this.isAttemptOver = false;
        await saveNewIssue(this.account, hasContent(draft) ? draft : null);
      } catch (error) {
        this.isSaved = false;
        storageError = String(error);
      }
      if (storageError !== this.state.storageError) this.show({ storageError });
    });
    return this.saving;
  }

  private show(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}

export const NewIssueContext = createContext(new NewIssueStore());
