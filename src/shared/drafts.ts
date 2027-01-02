// Texts and forms the user has not finished yet. They survive closing the issue and the app.
import { createContext, use, useEffect, useSyncExternalStore } from "react";
import {
  readDraft,
  readIssue,
  saveDraft,
  unfinishedFields,
  type Draft,
  type DraftField,
  type Edit,
} from "../backend";
import { changedIn, valueAfter, withValue } from "./filled";
import { createListeners } from "./listeners";

/** How long typing has to stop before the text is saved. */
const PAUSE = 300;

export interface DraftState {
  /** `undefined` until it is read, `null` when there is none. */
  draft?: Draft | null;
  /** Why it could not be read, or why the latest text is only here and not in the database. */
  error?: string;
}

interface Entry {
  issueId: string;
  field: DraftField;
  state: DraftState;
  isSaved: boolean;
  timer?: number;
  reading: Promise<void>;
  saving: Promise<void>;
  /** Set while the text becomes a change. */
  sending?: Promise<boolean>;
}

const UNREAD: DraftState = {};
/** Others come after them. */
const FIRST: DraftField[] = ["comment", "description", "summary"];

const STATUS_FORM = "status:";

/** Names the unfinished form of a status. */
export const statusForm = (statusId: string): DraftField => STATUS_FORM + statusId;
const isStatusForm = (field: DraftField) => field.startsWith(STATUS_FORM);

const REPLY = "reply:";

/** Names the unfinished reply to a comment, the first one of its thread. */
export const replyTo = (commentId: string): DraftField => REPLY + commentId;
export const isReply = (field: DraftField) => field.startsWith(REPLY);
/** The ID of that comment. `undefined` for all other texts. */
export const repliedTo = (field: DraftField) =>
  isReply(field) ? field.slice(REPLY.length) : undefined;

const EDIT = "edit:";

/** Names the unfinished change of a comment. */
export const editOf = (commentId: string): DraftField => EDIT + commentId;
/** The ID of that comment. `undefined` for all other texts. */
export const editedIn = (field: DraftField) =>
  field.startsWith(EDIT) ? field.slice(EDIT.length) : undefined;

/** What to call an unfinished text of a comment. `undefined` for all other texts. */
export const commentDraftName = (field: DraftField) =>
  isReply(field) ? "reply" : editedIn(field) !== undefined ? "edited comment" : undefined;

const keyOf = (issueId: string, field: DraftField) => `${field} ${issueId}`;

/** Knows the latest texts of one account at once and brings them to the database shortly after. */
export class Drafts {
  constructor(private readonly account = "") {}

  private readonly entries = new Map<string, Entry>();
  private readonly listeners = createListeners();

  readonly subscribe = this.listeners.subscribe;

  state(issueId: string, field: DraftField) {
    return this.entries.get(keyOf(issueId, field))?.state ?? UNREAD;
  }

  /**
   * Reads a text from an earlier start of the app. After that, this window knows best. Tries again
   * if it failed the last time.
   */
  read(issueId: string, field: DraftField) {
    const known = this.entries.get(keyOf(issueId, field));
    if (known && (known.state.draft !== undefined || !known.state.error)) return known.reading;
    const entry: Entry = {
      issueId,
      field,
      state: UNREAD,
      isSaved: true,
      reading: readDraft(this.account, issueId, field).then(
        (draft) => this.show(entry, { draft }),
        (error) => this.show(entry, { error: String(error) }),
      ),
      saving: Promise.resolve(),
    };
    this.entries.set(keyOf(issueId, field), entry);
    return entry.reading;
  }

  /** Reads every text of the issue. */
  async readAll(issueId: string) {
    for (const field of await unfinishedFields(this.account, issueId))
      void this.read(issueId, field);
  }

  /** The texts of the issue. The form of a status only returns when the user chooses it again. */
  unfinished(issueId: string) {
    const place = ({ field }: Entry) => FIRST.indexOf(field);
    return [...this.entries.values()]
      .filter((entry) => entry.issueId === issueId && entry.state.draft)
      .filter(({ field }) => !isStatusForm(field))
      .sort((a, b) => place(b) - place(a))
      .map(({ field }) => field);
  }

  /** `null` removes it. Only works once the old one is read, which could get lost otherwise. */
  change(issueId: string, field: DraftField, draft: Draft | null) {
    const entry = this.entries.get(keyOf(issueId, field));
    if (entry?.state.draft === undefined) return;
    this.replace(entry, draft);
  }

  /** Removes a draft, even one that cannot be read. */
  async forget(issueId: string, field: DraftField) {
    await this.read(issueId, field);
    const entry = this.entries.get(keyOf(issueId, field))!;
    if (entry.state.draft !== null) this.replace(entry, null);
  }

  /**
   * Notes in the unfinished forms of the issue what the user has changed elsewhere. Otherwise it
   * would look like the change of someone else. Never fails, because that is all that can happen.
   */
  async follow(issueId: string, edit: Edit) {
    const changed = changedIn(edit);
    if (changed.length === 0) return;
    try {
      const forms = (await unfinishedFields(this.account, issueId)).filter(isStatusForm);
      if (forms.length === 0) return;
      await Promise.all(forms.map((field) => this.read(issueId, field)));
      const issue = await readIssue(issueId);
      for (const field of forms) {
        const entry = this.entries.get(keyOf(issueId, field));
        const draft = entry?.state.draft;
        const own = draft?.status?.fields?.filter(({ id }) => changed.includes(id));
        if (!entry || !draft || !issue || !own?.length) continue;
        const base = own.reduce(
          (known, field) => withValue(known, field, valueAfter(edit, known, field, issue)),
          draft.base ?? [],
        );
        this.replace(entry, { ...draft, base });
      }
    } catch {
      // The form still works.
    }
  }

  private replace(entry: Entry, draft: Draft | null) {
    entry.isSaved = false;
    this.show(entry, { ...entry.state, draft });
    clearTimeout(entry.timer);
    if (draft) entry.timer = window.setTimeout(() => this.save(entry), PAUSE);
    else void this.save(entry);
  }

  /**
   * Runs `work`, which sends the text and never fails. Returns `false` when that is happening
   * already, also for a page that was closed meanwhile. The text would arrive twice.
   */
  async send(issueId: string, field: DraftField, work: () => Promise<boolean>) {
    const entry = this.entries.get(keyOf(issueId, field));
    if (!entry || entry.sending) return false;
    entry.sending = work();
    const isDone = await entry.sending;
    entry.sending = undefined;
    // A `flush` already waiting for the send must also wait for any remaining text.
    void this.save(entry);
    return isDone;
  }

  /** Saves everything that still waits for a pause. */
  async flush() {
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        await this.save(entry);
        // Sending the text changes the draft once more.
        await entry.sending;
        await entry.saving;
      }),
    );
  }

  /** Like `flush`, but rejects when a text is still only in this window. */
  async flushAll() {
    await this.flush();
    const unsaved = [...this.entries.values()].find(({ isSaved }) => !isSaved);
    if (!unsaved) return;
    const { field } = unsaved;
    const name = isStatusForm(field) ? "status change" : (commentDraftName(field) ?? field);
    throw `An unfinished ${name} could not be saved: ${unsaved.state.error}`;
  }

  private save(entry: Entry) {
    clearTimeout(entry.timer);
    const { draft } = entry.state;
    if (entry.isSaved || draft === undefined) return entry.saving;
    entry.isSaved = true;
    // One after the other, because the backend can overtake itself.
    const saving = entry.saving.then(async () => {
      let error: string | undefined;
      try {
        await saveDraft(this.account, entry.issueId, entry.field, draft);
      } catch (reason) {
        error = String(reason);
      }
      if (entry.saving !== saving) return;
      if (error !== undefined) entry.isSaved = false;
      if (error !== entry.state.error) this.show(entry, { ...entry.state, error });
    });
    entry.saving = saving;
    return saving;
  }

  private show(entry: Entry, state: DraftState) {
    entry.state = state;
    this.listeners.notify();
  }
}

export const DraftsContext = createContext(new Drafts());

/** Everything of the account that the user or Fettle has not finished yet. */
export interface Unfinished {
  /** Saves what still waits for a pause. */
  flush: () => Promise<unknown>;
  /** Rejects when leaving the account now would lose something. */
  flushAll: () => Promise<unknown>;
}

export const UnfinishedContext = createContext<Unfinished>({
  flush: async () => {},
  flushAll: async () => {},
});

/** Saves the latest text before the user turns to another app, closes the window or quits. */
export function useDraftSaving(drafts: Unfinished) {
  useEffect(() => {
    const flush = () => {
      void drafts.flush();
    };
    // Cmd+Q ends the app without a word, on Linux Ctrl+Q, but Cmd or Ctrl comes first.
    const onKeyDown = ({ key }: KeyboardEvent) => (key === "Meta" || key === "Control") && flush();
    window.addEventListener("blur", flush);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("blur", flush);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [drafts]);
}

/** The unfinished text of a field, which is saved at once when the field leaves the screen. */
export function useDraft(issueId: string, field: DraftField) {
  const drafts = use(DraftsContext);
  const state = useSyncExternalStore(drafts.subscribe, () => drafts.state(issueId, field));
  useEffect(() => {
    void drafts.read(issueId, field);
    return () => {
      void drafts.flush();
    };
  }, [drafts, issueId, field]);
  return state;
}

/** The unfinished texts of the issue. Only renders again when there is another one. */
export function useUnsent(issueId: string) {
  const drafts = use(DraftsContext);
  const fields = useSyncExternalStore(drafts.subscribe, () => drafts.unfinished(issueId).join(" "));
  useEffect(() => {
    // An editor says itself that it cannot read its text.
    drafts.readAll(issueId).catch(() => {});
  }, [drafts, issueId]);
  return new Map(
    fields
      .split(" ")
      .filter(Boolean)
      .map((field) => [field, drafts.state(issueId, field).draft!]),
  );
}
