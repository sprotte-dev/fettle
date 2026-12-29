import { saveDashboards, type Dashboard } from "../backend";

/**
 * Brings the dashboards of one account to the database. What could not be saved stays here for the
 * next try, because the user already sees it.
 */
export class DashboardSaver {
  private unsaved?: Dashboard[];
  private saving = Promise.resolve();
  /** Why the last try has failed. */
  private error?: string;

  constructor(private readonly account: string) {}

  /** Rejects with a message for the user. */
  save(dashboards: Dashboard[]) {
    this.unsaved = dashboards;
    return this.flushAll();
  }

  /** Tries again to save what has failed. */
  flush() {
    // One after the other, because the backend can overtake itself.
    this.saving = this.saving.then(async () => {
      const next = this.unsaved;
      if (!next) return;
      try {
        await saveDashboards(this.account, next);
        this.error = undefined;
        // The user can have changed them again meanwhile, which has its own try.
        if (this.unsaved === next) this.unsaved = undefined;
      } catch (error) {
        this.error = String(error);
      }
    });
    return this.saving;
  }

  /** Like `flush`, but rejects when the latest dashboards are still only in this window. */
  async flushAll() {
    await this.flush();
    if (this.error !== undefined) throw `The dashboards could not be saved: ${this.error}`;
  }
}
