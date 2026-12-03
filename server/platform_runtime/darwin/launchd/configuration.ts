/** A short descendant sweep never changes launchd's liveness decision. */
export const WORKER_SWEEP_SECONDS = 1;
export const WORKER_SWEEP_TERM_SECONDS = 0.2;
export const WORKER_SWEEP_LIMIT_NOTICE =
  'Mac Worker cleanup is best effort: a process that clears PANELS_WORKER_JOB cannot be identified by this sweep.';
export const WORKER_JOB_ENVIRONMENT_KEY = 'PANELS_WORKER_JOB';

/** Also embedded in the signed executable, so old launchers are never probed as a CLI. */
export const WORKER_LAUNCHER_MODE = '--panels-worker-spawn-v2';
export const WORKER_LAUNCHER_FALLBACK_NOTICE =
  'Mac Worker app launcher is unavailable or unusable. Starting through bare Node.';

/**
 * The one start budget for the macOS app-launcher path. Every nested timer derives from it, so
 * the inner process always fails first and records its own reason. Each process counts on its
 * own monotonic clock, so the nesting is by size, not by a shared deadline.
 */
export const APP_LAUNCHER_START_SECONDS = 30;
export interface AppLauncherStartBudget {
  /** The proxy, from its own start until provider admission. */
  readonly proxy: number;
  /** The signed app attempt. Bare Node fallback gets what is left of the proxy budget. */
  readonly app_attempt: number;
  /** The launch entry, from admission until the provider is spawned and recorded. */
  readonly entry: number;
  /** The executor waits for the proxy, the entry, the proxy's Node start and its record write. */
  readonly executor: number;
}
export function app_launcher_start_budget(
  seconds: number = APP_LAUNCHER_START_SECONDS,
): AppLauncherStartBudget {
  const entry = seconds / 6;
  const margin = seconds / 6;
  return { proxy: seconds, app_attempt: seconds / 2, entry, executor: seconds + entry + margin };
}
