import { createContext, use, useSyncExternalStore } from "react";
import { findAttachedPicture, uploadFile, type Issue } from "../backend";
import { createListeners } from "../shared/listeners";
import { isText, parseSaved } from "../shared/parseSaved";
import { announce } from "../shared/saved";

/** What the browser calls an image that is not from a file. */
export const PASTED_IMAGE = "image.png";

export interface Upload {
  id: number;
  issueId: string;
  issueKey: string;
  /** Missing when it is from an earlier start of the app, which cannot be started again. */
  file?: File;
  name: string;
  /** From 0 to 1. */
  share: number;
  /** Why it stopped. Only the user can start it again. */
  error?: string;
  /** Jira may already have the file. */
  unconfirmed?: boolean;
  /** Whether a text waits for it. No other file has its name. */
  isPicture?: boolean;
}

type Saved = Pick<Upload, "issueId" | "issueKey" | "name" | "error" | "unconfirmed">;

const areUploads = (saved: Saved[]) =>
  saved.every(
    ({ issueId, issueKey, name, error }) =>
      [issueId, issueKey, name].every(isText) && (error === undefined || isText(error)),
  );

const LOST =
  "Fettle was closed before Jira had confirmed this file. It may have arrived anyway, so look for it before you attach it again.";

/**
 * Files on their way to Jira, one after the other. They live outside of the page, so that they go
 * on when the user opens another issue, and never start twice when the page comes back. Their names
 * outlive the app, so that none of them gets lost in silence.
 */
export class Uploads {
  private all: Upload[] = [];
  private readonly listeners = createListeners();
  private queue = Promise.resolve();
  private latestId = 0;
  private saved = "[]";

  /** Whose issues they belong to. */
  constructor(private readonly account = "") {
    this.saved = localStorage.getItem(this.place) ?? "[]";
    this.all = (parseSaved(this.saved, areUploads) ?? []).map(({ error = LOST, ...upload }) => ({
      ...upload,
      id: ++this.latestId,
      share: 0,
      error,
      // Older versions saved interrupted uploads with only the warning.
      unconfirmed: upload.unconfirmed ?? error === LOST,
    }));
  }

  readonly current = () => this.all;

  readonly subscribe = this.listeners.subscribe;

  /** Only for pictures of texts, because other files can have the same name. */
  named(issueId: string, name: string) {
    return this.all.find((upload) => upload.issueId === issueId && upload.name === name);
  }

  add(issue: Issue, files: File[]) {
    for (const file of files) this.start(issue, { file, name: nameOf(file, this.latestId + 1) });
  }

  /** Adds pictures of a text and returns their names, by which the text finds them again. */
  addPictures(issue: Issue, files: File[]) {
    return files.map((file) => {
      const name = uniqueName(file);
      this.addPicture(issue, file, name);
      return name;
    });
  }

  /** `name` is from `uniqueName`. */
  addPicture(issue: Issue, file: File, name: string) {
    this.start(issue, { file, name, isPicture: true });
  }

  /** Resolves once none of these files is on its way any more, to whether all have arrived. */
  settled(issueId: string, names: string[]) {
    return new Promise<boolean>((resolve) => {
      const look = () => {
        const left = names.flatMap((name) => this.named(issueId, name) ?? []);
        if (left.some(({ error }) => error === undefined)) return;
        stop();
        resolve(left.length === 0);
      };
      const stop = this.subscribe(look);
      look();
    });
  }

  private start(
    { id: issueId, key: issueKey }: Issue,
    upload: Pick<Upload, "file" | "name" | "isPicture">,
  ) {
    const id = ++this.latestId;
    this.set([...this.all, { ...upload, id, issueId, issueKey, share: 0 }], id);
  }

  retry(id: number) {
    const upload = this.find(id);
    if (!upload?.file || upload.error === undefined) return;
    const all = this.all.map((item) =>
      item.id === id ? { ...item, share: 0, error: undefined } : item,
    );
    this.set(all, id);
  }

  dismiss(id: number) {
    this.set(this.all.filter((upload) => upload.id !== id));
  }

  /** Forgets a file of an earlier start of the app, because someone has looked for it in Jira. */
  forgetLost(issueId: string, name: string) {
    const lost = this.named(issueId, name);
    if (lost && !lost.file) this.dismiss(lost.id);
  }

  /** Rejects while a file is on its way, which only works with the login it was started with. */
  async flushAll() {
    const unfinished = this.all.find(({ error }) => error === undefined);
    if (unfinished) {
      throw `${unfinished.name} is still on its way to ${unfinished.issueKey}. Try again when it is attached.`;
    }
  }

  private send(id: number) {
    this.queue = this.queue.then(async () => {
      const upload = this.find(id)!;
      const { issueId, file, name, isPicture } = upload;
      let { unconfirmed } = upload;
      const onProgress = (share: number) => this.change(id, { share });
      try {
        // The name tells whether Jira already has it, even if its answer got lost.
        const isThere =
          isPicture && unconfirmed && (await findAttachedPicture(this.account, issueId, name));
        if (!isThere) {
          unconfirmed = undefined;
          const outcome = await uploadFile(this.account, issueId, file!, name, onProgress);
          if (outcome.result === "unconfirmed") {
            this.change(id, { error: outcome.reason, unconfirmed: true });
            return;
          }
        }
        // The file is in the list before its progress disappears.
        const changed = { issues: [issueId], lists: [], projects: false };
        await announce(this.account, changed);
        this.dismiss(id);
      } catch (error) {
        this.change(id, { error: String(error), unconfirmed });
      }
    });
  }

  private get place() {
    return `${this.account} uploads`;
  }

  private find(id: number) {
    return this.all.find((upload) => upload.id === id);
  }

  private change(id: number, change: Partial<Upload>) {
    this.set(this.all.map((upload) => (upload.id === id ? { ...upload, ...change } : upload)));
  }

  private set(all: Upload[], starting?: number) {
    const saved = JSON.stringify(
      all.map(({ issueId, issueKey, name, error, unconfirmed }): Saved => ({
        issueId,
        issueKey,
        name,
        error,
        unconfirmed,
      })),
    );
    try {
      // Most changes are only about the progress.
      if (saved !== this.saved) localStorage.setItem(this.place, saved);
      this.saved = saved;
      if (starting !== undefined) this.send(starting);
    } catch (reason) {
      // Never send an unrecorded file. Already completed uploads must still leave the queue.
      if (starting !== undefined) {
        const error = `Fettle could not save the upload: ${String(reason)}`;
        all = all.map((item) => (item.id === starting ? { ...item, error } : item));
      }
    }
    this.all = all;
    this.listeners.notify();
  }
}

/** Every pasted image has the same name, and texts could not tell them apart. */
function nameOf({ name }: File, id: number) {
  // The Finder takes umlauts apart, and other systems show that.
  return name === PASTED_IMAGE ? `image-${timeNow()}-${id}.png` : name.normalize();
}

const timeNow = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");

/** Jira's HTML shows the first file for all that have the same name. */
export function uniqueName({ name }: File) {
  const [, stem, ending = ""] = /^(.*?)(\.\w+)?$/s.exec(name.normalize())!;
  // Jira replaces some other characters, and the name has to stay the same.
  const safe = stem.replace(/\s/g, " ").replace(/[^\p{L}\p{N} ._()-]/gu, "_");
  const start = name === PASTED_IMAGE ? `image-${timeNow()}` : /^.{0,100}/u.exec(safe)![0];
  const [random] = crypto.getRandomValues(new Uint32Array(1));
  return `${start}-${random.toString(16).padStart(8, "0")}${ending}`;
}

export const UploadsContext = createContext(new Uploads());

export function useUploads(issueId: string) {
  const uploads = use(UploadsContext);
  const all = useSyncExternalStore(uploads.subscribe, uploads.current);
  return { uploads, shown: all.filter((upload) => upload.issueId === issueId) };
}
