/**
 * The one usage refresh. Every caller joins the run under way, so the page, the popover and the
 * iPhone show the same progress. The run is kept in memory: a restart ends it, and the saved
 * figures and failures stay.
 */
export interface UsageRefreshPair {
  readonly machine_id: string;
  readonly backend_key: string;
}
export interface UsageRefreshView {
  /** Every pair the running refresh asks. Empty when no refresh runs. */
  readonly members: readonly UsageRefreshPair[];
  /** The keys of the pairs that have not answered yet. */
  readonly pending: ReadonlySet<string>;
}
export function usage_refresh_pair_key(pair: UsageRefreshPair): string {
  return JSON.stringify([pair.machine_id, pair.backend_key]);
}
export class UsageRefreshRun {
  #members: readonly UsageRefreshPair[] = [];
  #pending = new Set<string>();
  #running: Promise<void> | null = null;

  view(): UsageRefreshView {
    return { members: this.#members, pending: this.#pending };
  }
  /**
   * Start a run, or join the one under way. `announce` tells open screens to read again: when the
   * run starts, when each pair answers, and when the run ends.
   */
  start(
    pairs: readonly UsageRefreshPair[],
    refresh: (pair: UsageRefreshPair) => Promise<void>,
    announce: () => void,
  ): Promise<void> {
    if (this.#running !== null) return this.#running;
    if (pairs.length === 0) return Promise.resolve();
    this.#members = [...pairs];
    this.#pending = new Set(pairs.map(usage_refresh_pair_key));
    announce();
    this.#running = Promise.all(
      pairs.map(async (pair) => {
        try {
          await refresh(pair);
        } catch (error) {
          console.error(
            `usage refresh failed machine=${pair.machine_id} backend=${pair.backend_key}`,
            error,
          );
        } finally {
          this.#pending.delete(usage_refresh_pair_key(pair));
          announce();
        }
      }),
    ).then(() => {
      this.#members = [];
      this.#running = null;
      announce();
    });
    return this.#running;
  }
}
