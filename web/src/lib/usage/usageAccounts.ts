/**
 * Usage by account: `GET /api/conversation/usage/accounts`. The Usage page, the model popover
 * and the iPhone read the same server reading and start the same refresh.
 */
import { fetchJson } from "../api";

export type UsageAccountFailure = {
  readonly outcome: "unavailable" | "unauthenticated" | "failed";
  /** Short words for a line such as "Couldn’t refresh · not signed in". */
  readonly reason: string;
  readonly detail: string | null;
  readonly failed_at: string;
};
export type UsageAccountWindow = {
  readonly id: string;
  readonly kind: "five_hour" | "seven_day";
  /** "7 days · Fable". */
  readonly label: string;
  readonly used_percent: number;
  /** Whole percentage left for display. */
  readonly remaining_percent: number;
  /** Null when the provider names no reset. */
  readonly resets_at: string | null;
  readonly model_scope: string | null;
};
export type UsageAccount = {
  readonly account_key: string;
  readonly backend_key: string;
  readonly account_label: string | null;
  readonly plan: string | null;
  /** Null: no figures yet. */
  readonly observed_at: string | null;
  readonly windows: readonly UsageAccountWindow[];
  readonly checking: boolean;
  readonly failure: UsageAccountFailure | null;
};
export type UsageAccounts = {
  readonly refresh: { readonly running: boolean; readonly accounts_checking: number; readonly accounts_in_run: number };
  /** The freshest figures of any account. */
  readonly observed_at: string | null;
  readonly accounts: readonly UsageAccount[];
};

export function readUsageAccounts(): Promise<UsageAccounts> {
  return fetchJson("/api/conversation/usage/accounts");
}
/** Start the one refresh, or join the run under way. It answers at once, as the run starts. */
export function refreshUsageAccounts(): Promise<UsageAccounts> {
  return fetchJson("/api/conversation/usage/refresh", { method: "POST" });
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** "5d 8h", "2h 44m", "44m". Empty when the provider names no reset. */
export function resetsIn(resetsAt: string | null, now: number): string {
  if (resetsAt === null) return "";
  const left = Math.max(0, Date.parse(resetsAt) - now);
  if (Number.isNaN(left)) return "";
  // Round once, then split, so a reset never reads "20h 60m".
  if (left >= DAY) {
    const hours = Math.round(left / HOUR);
    return hours % 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours / 24}d`;
  }
  const minutes = Math.round(left / MINUTE);
  if (minutes < 60) return `${minutes}m`;
  return minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`;
}
/** "just now", "12 min ago", "3 h ago", "2 d ago". */
export function ago(at: string, now: number): string {
  const minutes = Math.round((now - Date.parse(at)) / MINUTE);
  if (Number.isNaN(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}
/** The header line of an account whose refresh failed. */
export function failureNote(account: Pick<UsageAccount, "failure" | "observed_at">, now: number): string | null {
  if (account.failure === null) return null;
  return account.observed_at === null
    ? `Couldn’t refresh · ${account.failure.reason}`
    : `Couldn’t refresh · figures from ${ago(account.observed_at, now)}`;
}
/** The line above the ledger: progress while a refresh runs, else the one observed time. */
export function observedLine(value: UsageAccounts, now: number): string {
  if (value.refresh.running)
    return `Checking ${value.refresh.accounts_checking} of ${value.refresh.accounts_in_run} accounts…`;
  return value.observed_at === null ? "" : `Observed ${ago(value.observed_at, now)}`;
}
