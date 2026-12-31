import { createContext, use, useSyncExternalStore } from "react";
import { uploadFile, type Issue } from "../backend";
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

  add({ id: issueId, key: issueKey }: Issue, files: File[]) {
    for (const file of files) {
      const id = ++this.latestId;
      this.set(
        [...this.all, { id, issueId, issueKey, file, name: nameOf(file, id), share: 0 }],
        id,
      );
    }
  }

  retry(id: number) {
    const upload = this.find(id);
    if (!upload?.file || upload.error === undefined) return;
    const all = this.all.map((item) =>
      item.id === id ? { ...item, share: 0, error: undefined, unconfirmed: undefined } : item,
    );
    this.set(all, id);
  }

  dismiss(id: number) {
    this.set(this.all.filter((upload) => upload.id !== id));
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
      const { issueId, file, name } = this.find(id)!;
      const onProgress = (share: number) => this.change(id, { share });
      try {
        const outcome = await uploadFile(this.account, issueId, file!, name, onProgress);
        if (outcome.result === "unconfirmed") {
          this.change(id, { error: outcome.reason, unconfirmed: true });
          return;
        }
        // The file is in the list before its progress disappears.
        await announce({ issues: [issueId], lists: [], projects: false });
        this.dismiss(id);
      } catch (error) {
        this.change(id, { error: String(error) });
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
  if (name !== PASTED_IMAGE) return name.normalize();
  const time = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return `image-${time}-${id}.png`;
}

export const UploadsContext = createContext(new Uploads());

export function useUploads(issueId: string) {
  const uploads = use(UploadsContext);
  const all = useSyncExternalStore(uploads.subscribe, uploads.current);
  return { uploads, shown: all.filter((upload) => upload.issueId === issueId) };
}
