// Reads from the database and reads again when something has changed there.
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  changeIssue,
  changeSeveralIssues,
  keepIssue,
  readIssueRow,
  type Edit,
  type IssueEdit,
  type SyncEvent,
} from "../backend";

/** What changes without a sync. */
type Local = "session" | "savedFilters";
type KnownChange = SyncEvent["changed"] & { local?: Local };

/** "all" when nobody knows what exactly. */
export type Changed = KnownChange | "all";

/**
 * Whether something is about another account than this one, whose issues can have the same IDs.
 * `null` is about every account. Before the window knows its account, everything is about it.
 */
export const isOther = (about: string | null, account: string) =>
  about !== null && account !== "" && about !== account;

const listeners = new Set<(about: string | null, changed: Changed) => unknown>();

/**
 * Everything on the screen that shows changed data of the account reads it again. Resolves once it
 * has. What is announced can end after the window has switched to another account.
 */
export async function announce(account: string | null, changed: Changed) {
  await Promise.all([...listeners].map((listener) => listener(account, changed)));
}

export const announceLocal = (account: string | null, local: Local) =>
  announce(account, { issues: [], lists: [], projects: false, local });

type Handler = (issueIds: string[]) => (isSaved: boolean) => void;
type StartListener = (account: string, issueIds: string[]) => ReturnType<Handler> | undefined;
const startListeners = new Set<StartListener>();

/**
 * Runs before an edit of the account on the screen is saved, while everything still looks as
 * before. What it returns runs once the edit is on the screen, or has failed.
 */
export function useEditing(handle: Handler) {
  const account = useAccount();
  const listener = useEffectEvent((edited: string, issueIds: string[]) =>
    edited === account ? handle(issueIds) : undefined,
  );
  useEffect(() => {
    const listen: StartListener = (edited, issueIds) => listener(edited, issueIds);
    startListeners.add(listen);
    return () => {
      startListeners.delete(listen);
    };
  }, []);
}

/** `save` edits these issues of the account. Resolves once everything shows it. */
export async function saveAndShow(
  account: string,
  issueIds: string[],
  save: () => Promise<unknown>,
) {
  const ends = [...startListeners].map((listener) => listener(account, issueIds));
  try {
    await save();
    await announce(account, "all");
  } catch (error) {
    for (const end of ends) end?.(false);
    throw error;
  }
  for (const end of ends) end?.(true);
}

const editListeners = new Set<(account: string, issueId: string, edit: Edit) => void>();

/**
 * Runs after the user has edited an issue of the account anywhere in the window. An edit can end
 * after the window has switched to another account, whose issues can have the same IDs.
 */
export function useEdited(account: string, handle: (issueId: string, edit: Edit) => void) {
  const listener = useEffectEvent((edited: string, issueId: string, edit: Edit) => {
    if (edited === account) handle(issueId, edit);
  });
  useEffect(() => {
    const listen = (edited: string, issueId: string, edit: Edit) => listener(edited, issueId, edit);
    editListeners.add(listen);
    return () => {
      editListeners.delete(listen);
    };
  }, []);
}

/**
 * Saves the edit and shows it everywhere. Rejects with a message for the user. `before` is what the
 * field contained when the user began to change it, for fields that take a while.
 */
export async function saveEdit(account: string, issueId: string, edit: Edit, before?: Edit) {
  await saveAndShow(account, [issueId], () => changeIssue(account, issueId, edit, before));
  for (const listener of editListeners) listener(account, issueId, edit);
}

/** Like `saveEdit` for several issues. Either all of them change or none. */
export async function saveEdits(account: string, edits: IssueEdit[]) {
  if (edits.length === 0) return;
  const ids = edits.map(({ id }) => id);
  await saveAndShow(account, ids, () => changeSeveralIssues(account, edits));
  for (const { id, edit } of edits) {
    for (const listener of editListeners) listener(account, id, edit);
  }
}

/** Runs when data of the account on the screen has changed. Outside of `MemoryContext`, of any. */
export function useChanged(handle: (changed: Changed) => unknown) {
  const account = useAccount();
  const listener = useEffectEvent((about: string | null, changed: Changed) =>
    isOther(about, account) ? undefined : handle(changed),
  );
  useEffect(() => {
    const listen = (about: string | null, changed: Changed) => listener(about, changed);
    listeners.add(listen);
    return () => {
      listeners.delete(listen);
    };
  }, []);
}

interface Cached {
  value: unknown;
  isOutdated: boolean;
}

/**
 * What outlives a page, so that going back to it is instant and finds everything in place. Every
 * account has its own.
 */
export class Memory {
  /** Selections, scroll positions and filters. */
  readonly places = new Map<string, unknown>();
  /** By `listKey`. */
  readonly lists = new Map<string, Cached>();
  /**
   * The names of everything the user has filtered by, by field and value. A chosen person can be on
   * no issue any more, and their ID says nothing.
   */
  readonly names = new Map<string, string>();
  /**
   * The IDs of the issues that stay saved although the user's changes can take them out of every
   * list, by the page where they are ticked.
   */
  readonly selected = new Map<string, string[]>();
  /** The IDs in `selected` that the database knows. */
  savedSelection?: string;
  private readonly listeners = new Set<() => void>();

  constructor(readonly account = "") {
    if (!account) return;
    // Older versions saved these without the account.
    for (const key of Object.keys(localStorage)) {
      if (!/^(arrangement:|sprint:|create$)/.test(key)) continue;
      if (this.stored(key) === null) this.store(key, localStorage.getItem(key)!);
      localStorage.removeItem(key);
    }
  }

  /** Like `localStorage`. */
  stored(key: string) {
    return localStorage.getItem(`${this.account} ${key}`);
  }

  store(key: string, value: string) {
    localStorage.setItem(`${this.account} ${key}`, value);
    for (const listener of this.listeners) listener();
  }

  readonly listen = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Of a page and its columns, whose IDs start with the one of the page. */
  forgetScroll(pageId: string) {
    const scroll = `scroll:${pageId}`;
    for (const key of this.places.keys()) {
      if (key === scroll || key.startsWith(`${scroll}/`)) this.places.delete(key);
    }
  }

  outdate(changed: Changed) {
    const keys = changed === "all" ? [...this.lists.keys()] : changed.lists.map(listKey);
    for (const key of keys) {
      const cached = this.lists.get(key);
      if (cached) cached.isOutdated = true;
    }
  }
}

/** Adds the issue to those that the user has opened, which stay on this Mac. */
export async function keepOpened(memory: Memory, issueId: string) {
  await keepIssue(memory.account, issueId);
  memory.outdate({ issues: [], lists: [{ kind: "recent" }], projects: false });
}

export const MemoryContext = createContext(new Memory());
export const useAccount = () => use(MemoryContext).account;

/** What is stored under the key. Both halves of the window can show and change it. */
export function useStored(key: string) {
  const memory = use(MemoryContext);
  const value = useSyncExternalStore(memory.listen, () => memory.stored(key));
  return [value, (value: string) => memory.store(key, value)] as const;
}

/** Like `useState`, but the value is still there after leaving the page and coming back. */
export function useRemembered<T>(key: string, initial: T) {
  const { places } = use(MemoryContext);
  const [value, setValue] = useState(() => (places.has(key) ? (places.get(key) as T) : initial));
  useEffect(() => {
    places.set(key, value);
  }, [places, key, value]);
  return [value, setValue] as const;
}

/** Names a list, or anything else that is like one. */
export const listKey = (list: { kind: string; id?: string | number }) =>
  "id" in list ? `${list.kind}:${list.id}` : list.kind;

interface Options<T> {
  /** Names what is read. A new key reads again. */
  key: string;
  read: () => Promise<T>;
  isAffected: (changed: KnownChange) => boolean;
  /** Shows the last value for the key at once and reads again only when it is outdated. */
  cache?: Map<string, Cached>;
}

/** After an error, the last value stays. */
export function useSaved<T>({ key, read, isAffected, cache }: Options<T>) {
  // It stays here even when the cache is emptied.
  const [result, setResult] = useState<{ key: string; value?: T; error?: string } | undefined>(() =>
    cache?.has(key) ? { key, value: cache.get(key)!.value as T } : undefined,
  );
  const latestRequest = useRef(0);
  const current =
    result?.key === key ? result : { key, value: cache?.get(key)?.value as T | undefined };

  const load = useEffectEvent(async () => {
    const request = ++latestRequest.current;
    // A slow older answer must not replace a newer one.
    const isLatest = () => request === latestRequest.current;
    try {
      const value = await read();
      if (!isLatest()) return;
      cache?.set(key, { value, isOutdated: false });
      setResult({ key, value });
    } catch (error) {
      if (isLatest()) setResult({ key, value: current.value, error: String(error) });
    }
  });

  useEffect(() => {
    if (cache?.get(key)?.isOutdated !== false) void load();
    return () => {
      // A counter, not an element, so the latest value is the right one.
      // oxlint-disable-next-line react-hooks/exhaustive-deps
      latestRequest.current++;
    };
  }, [key, cache]);

  useChanged((changed) => {
    // `useChanged` calls this from an effect.
    // oxlint-disable-next-line react-hooks/rules-of-hooks
    if (changed === "all" || isAffected(changed)) return load();
  });

  return current;
}

/**
 * The same object as long as its content is the same. An edit reads everything again, and another
 * object would sort every list again.
 */
export function useUnchanged<T>(value: T) {
  const text = JSON.stringify(value);
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => value, [text]);
}

/** What the lists show of an issue. `null` when it is gone. */
export function useIssueRow(id: string) {
  const account = useAccount();
  const { value } = useSaved({
    key: id,
    read: () => readIssueRow(account, id),
    isAffected: ({ issues }) => issues.includes(id),
  });
  return value;
}
