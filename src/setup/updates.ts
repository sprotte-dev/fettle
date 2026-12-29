import { createContext, use, useSyncExternalStore } from "react";
import { about, findUpdate, type NewVersion } from "../backend";
import { createListeners } from "../shared/listeners";

/** Belongs to this Mac, not to an account. */
const KEY = "updates";
const DAY = 24 * 60 * 60 * 1000;
/** How often Fettle looks whether a day is over. The Mac may have slept in between. */
const PAUSE = 60 * 60 * 1000;

interface Saved {
  isOff?: boolean;
  /** When GitHub has answered last. */
  checked?: number;
  /** It had a new version then. After a restart, Fettle has to ask again before it can install it. */
  isWaiting?: boolean;
}

interface State {
  /** Only a release can be updated. */
  isPossible: boolean;
  /** Whether Fettle looks for new versions on its own. */
  isAutomatic: boolean;
  found?: NewVersion;
}

const saved = (): Saved => JSON.parse(localStorage.getItem(KEY) ?? "{}");
const save = (change: Saved) =>
  localStorage.setItem(KEY, JSON.stringify({ ...saved(), ...change }));

/** Looks for new versions of Fettle once a day. */
export class Updates {
  private state: State = { isPossible: false, isAutomatic: !saved().isOff };
  private readonly listeners = createListeners();
  private isHeld = false;

  readonly current = () => this.state;

  readonly subscribe = this.listeners.subscribe;

  /** Returns a function that stops it. */
  start() {
    const checkWhenDue = () => {
      const { checked = 0, isWaiting } = saved();
      const { isPossible, isAutomatic, found } = this.state;
      if (!isPossible || !isAutomatic || this.isHeld) return;
      // The clock of the Mac may have been wrong, so the last time can also be in the future.
      const isDue = Math.abs(Date.now() - checked) >= DAY || (isWaiting && !found);
      // Without a connection, the next try is soon enough.
      if (isDue) this.check().catch(() => {});
    };
    about().then(
      ({ canUpdate }) => {
        this.set({ isPossible: canUpdate });
        checkWhenDue();
      },
      () => {},
    );
    const timer = setInterval(checkWhenDue, PAUSE);
    return () => clearInterval(timer);
  }

  /** Rejects when GitHub cannot be reached. */
  async check() {
    const found = (await findUpdate()) ?? undefined;
    this.set({ found });
    save({ checked: Date.now(), isWaiting: found !== undefined });
    return found;
  }

  /** The version must not change while the user decides about it. Returns a function that ends it. */
  hold() {
    this.isHeld = true;
    return () => {
      this.isHeld = false;
    };
  }

  choose(isAutomatic: boolean) {
    save({ isOff: !isAutomatic });
    this.set({ isAutomatic });
  }

  private set(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    this.listeners.notify();
  }
}

export const UpdatesContext = createContext(new Updates());

export function useUpdates() {
  const updates = use(UpdatesContext);
  return { updates, ...useSyncExternalStore(updates.subscribe, updates.current) };
}
