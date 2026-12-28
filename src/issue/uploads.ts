import { createContext, use, useSyncExternalStore } from "react";
import { uploadFile, type Issue } from "../backend";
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
  /** Why it has failed. Only the user can start it again. */
  error?: string;
}

type Saved = Pick<Upload, "issueId" | "issueKey" | "name" | "error">;

const LOST =
  "Fettle was closed before Jira had confirmed this file. It may have arrived anyway, so look for it before you attach it again.";

/**
 * Files on their way to Jira, one after the other. They live outside of the page, so that they go
 * on when the user opens another issue, and never start twice when the page comes back. Their names
 * outlive the app, so that none of them gets lost in silence.
 */
export class Uploads {
  private all: Upload[] = [];
  private readonly listeners = new Set<() => void>();
  private queue = Promise.resolve();
  private latestId = 0;
  private saved = "[]";

  /** Whose issues they belong to. */
  constructor(private readonly account = "") {
    this.saved = localStorage.getItem(this.place) ?? "[]";
    this.all = (JSON.parse(this.saved) as Saved[]).map(({ error = LOST, ...upload }) => ({
      ...upload,
      id: ++this.latestId,
      share: 0,
      error,
    }));
  }

  readonly current = () => this.all;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  add({ id: issueId, key: issueKey }: Issue, files: File[]) {
    for (const file of files) {
      const id = ++this.latestId;
      this.set([...this.all, { id, issueId, issueKey, file, name: nameOf(file, id), share: 0 }]);
      this.send(id);
    }
  }

  retry(id: number) {
    if (this.find(id)?.error === undefined) return;
    this.change(id, { share: 0, error: undefined });
    this.send(id);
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
        await uploadFile(this.account, issueId, file!, name, onProgress);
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

  private set(all: Upload[]) {
    this.all = all;
    const saved = JSON.stringify(
      all.map(({ issueId, issueKey, name, error }): Saved => ({ issueId, issueKey, name, error })),
    );
    // Most changes are only about the progress.
    if (saved !== this.saved) localStorage.setItem(this.place, saved);
    this.saved = saved;
    for (const listener of this.listeners) listener();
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
