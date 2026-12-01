/** Project only persisted provider observations into the existing limits cards. */
import type { BackendUsageAccount, CachedBackendUsage } from '../backend_usage/contracts.ts';
import { datetime_json } from '../snapshot/presentation.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from './contracts.ts';

/**
 * One machine's saved observation for one backend, with the account it was read for. Limits
 * belong to the account, so the browser merges readings that name the same one.
 */
export interface MachineUsageLimits extends BackendUsageAccount {
  readonly machine_id: string;
  readonly machine_name: string;
  readonly backend_key: BackendInstanceId;
  readonly limits: ServerProviderUsageLimits;
  /**
   * The account the figures were read for, when the card now names another one. The figures
   * belong to that previous account. Null when they belong to the account above.
   */
  readonly previous_account_label: string | null;
  /** When the machine last answered for the card that names the account. */
  readonly card_read_at: string | null;
  /** The last card read since then that the machine did not answer. */
  readonly card_refresh_failure: { readonly failed_at: string; readonly reason: string } | null;
}
export function presentProviderLimits(observation: CachedBackendUsage): ServerProviderUsageLimits {
  const windows = observation.windows.map(
    (window) =>
      ({
        id: window.id,
        kind: window.kind === 'five_hour' ? 'session' : 'weekly',
        label: window.label,
        usedPercent: window.used_percent,
        ...(window.resets_at === null ? {} : { resetsAt: datetime_json(window.resets_at) }),
        ...(window.window_duration_mins === null
          ? {}
          : { windowDurationMins: window.window_duration_mins }),
      }) as ServerProviderUsageWindow,
  );
  return {
    checkedAt: datetime_json(observation.observed_at),
    windows,
  } as ServerProviderUsageLimits;
}
