import { createContext, use, useSyncExternalStore } from "react";
import { uploadFile } from "../backend";
import { announce } from "../shared/saved";

export interface Upload {
  id: number;
  issueId: string;
  file: File;
  name: string;
  /** From 0 to 1. */
  share: number;
  /** Why it has failed. Only the user can start it again. */
  error?: string;
}

/**
 * Files on their way to Jira, one after the other. They live outside of the page, so that they go
 * on when the user opens another issue, and never start twice when the page comes back.
 */
export class Uploads {
  private all: Upload[] = [];
  private readonly listeners = new Set<() => void>();
  private queue = Promise.resolve();
  private latestId = 0;

  readonly current = () => this.all;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  add(issueId: string, files: File[]) {
    for (const file of files) {
      const id = ++this.latestId;
      this.set([...this.all, { id, issueId, file, name: nameOf(file), share: 0 }]);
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

  private send(id: number) {
    this.queue = this.queue.then(async () => {
      const { issueId, file, name } = this.find(id)!;
      try {
        await uploadFile(issueId, file, name, (share) => this.change(id, { share }));
        // The file is in the list before its progress disappears.
        await announce({ issues: [issueId], lists: [], projects: false });
        this.dismiss(id);
      } catch (error) {
        this.change(id, { error: String(error) });
      }
    });
  }

  private find(id: number) {
    return this.all.find((upload) => upload.id === id);
  }

  private change(id: number, change: Partial<Upload>) {
    this.set(this.all.map((upload) => (upload.id === id ? { ...upload, ...change } : upload)));
  }

  private set(all: Upload[]) {
    this.all = all;
    for (const listener of this.listeners) listener();
  }
}

/** Every pasted image has the same name, and texts could not tell them apart. */
function nameOf({ name }: File) {
  // The Finder takes umlauts apart, and other systems show that.
  if (name !== "image.png") return name.normalize();
  const time = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return `image-${time}.png`;
}

export const UploadsContext = createContext(new Uploads());

export function useUploads(issueId: string) {
  const uploads = use(UploadsContext);
  const all = useSyncExternalStore(uploads.subscribe, uploads.current);
  return { uploads, shown: all.filter((upload) => upload.issueId === issueId) };
}
