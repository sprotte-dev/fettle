/**
 * Brings a setting of one account to the database. What could not be saved stays here for the next
 * try, because the user already sees it.
 */
export class Saver<T> {
  private unsaved?: T;
  private saving = Promise.resolve();
  /** Why the last try has failed. */
  private error?: string;

  constructor(
    /** For the message, like "The dashboards". */
    private readonly name: string,
    private readonly write: (value: T) => Promise<void>,
  ) {}

  /** Rejects with a message for the user. */
  save(value: T) {
    this.unsaved = value;
    return this.flushAll();
  }

  /** Tries again to save what has failed. */
  flush() {
    // One after the other, because the backend can overtake itself.
    this.saving = this.saving.then(async () => {
      const next = this.unsaved;
      if (!next) return;
      try {
        await this.write(next);
        this.error = undefined;
        // The user can have changed it again meanwhile, which has its own try.
        if (this.unsaved === next) this.unsaved = undefined;
      } catch (error) {
        this.error = String(error);
      }
    });
    return this.saving;
  }

  /** Like `flush`, but rejects when the latest value is still only in this window. */
  async flushAll() {
    await this.flush();
    if (this.error !== undefined) throw `${this.name} could not be saved: ${this.error}`;
  }
}
