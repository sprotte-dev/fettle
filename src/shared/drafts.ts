// Texts the user has not finished yet. They survive closing the issue and the app.
import { createContext, use, useEffect, useSyncExternalStore } from "react";
import { onClose, readDraft, saveDraft, type Draft, type DraftField } from "../backend";
import { createListeners } from "./listeners";

/** How long typing has to stop before the text is saved. */
const PAUSE = 300;
/** How long the window waits for the database before it closes anyway. */
const LONGEST_WAIT = 1000;

interface State {
  /** `undefined` until it is read, `null` when there is none. */
  draft?: Draft | null;
  /** Why it could not be read, or why the latest text is only here and not in the database. */
  error?: string;
}

interface Entry {
  issueId: string;
  field: DraftField;
  state: State;
  isSaved: boolean;
  timer?: number;
  reading: Promise<void>;
  saving: Promise<void>;
  /** Set while the text becomes a change. */
  sending?: Promise<boolean>;
}

const UNREAD: State = {};
const FIELDS: DraftField[] = ["summary", "description", "comment"];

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

  /** `null` removes it. Only works once the old one is read, which could get lost otherwise. */
  change(issueId: string, field: DraftField, draft: Draft | null) {
    const entry = this.entries.get(keyOf(issueId, field));
    if (entry?.state.draft === undefined) return;
    entry.isSaved = false;
    this.show(entry, { ...entry.state, draft });
    clearTimeout(entry.timer);
    if (draft) entry.timer = window.setTimeout(() => this.save(entry), PAUSE);
    else this.save(entry);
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
    // A close already waiting for the send must also wait for any remaining text.
    this.save(entry);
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
    if (unsaved) throw `An unfinished ${unsaved.field} could not be saved: ${unsaved.state.error}`;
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

  private show(entry: Entry, state: State) {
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

/** Saves the latest text before the window closes or the user turns to another app. */
export function useDraftSaving(drafts: Unfinished) {
  useEffect(() => {
    const flush = async () => {
      await drafts.flush();
    };
    // Cmd+Q ends the app without a word, but Cmd comes first.
    const onKeyDown = ({ key }: KeyboardEvent) => key === "Meta" && flush();
    window.addEventListener("blur", flush);
    window.addEventListener("keydown", onKeyDown, true);
    const closing = onClose(() =>
      Promise.race([flush(), new Promise<void>((resolve) => setTimeout(resolve, LONGEST_WAIT))]),
    );
    return () => {
      window.removeEventListener("blur", flush);
      window.removeEventListener("keydown", onKeyDown, true);
      closing.then((stop) => stop());
    };
  }, [drafts]);
}

/** The unfinished text of a field, which is saved at once when the field leaves the screen. */
export function useDraft(issueId: string, field: DraftField) {
  const drafts = use(DraftsContext);
  const state = useSyncExternalStore(drafts.subscribe, () => drafts.state(issueId, field));
  useEffect(() => {
    drafts.read(issueId, field);
    return () => {
      drafts.flush();
    };
  }, [drafts, issueId, field]);
  return state;
}

/** The fields of the issue with an unfinished text. Only renders again when these change. */
export function useUnsent(issueId: string) {
  const drafts = use(DraftsContext);
  const fields = useSyncExternalStore(drafts.subscribe, () =>
    FIELDS.filter((field) => drafts.state(issueId, field).draft).join(" "),
  );
  useEffect(() => {
    for (const field of FIELDS) drafts.read(issueId, field);
  }, [drafts, issueId]);
  return fields.split(" ").filter(Boolean) as DraftField[];
}
