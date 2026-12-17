/**
 * Usage by account: the one reading that the Usage page, the model popover and the iPhone show.
 * Each machine keeps its own figures for each backend. An account signed in on several machines
 * is one entry here, with its freshest figures. Machines never leave this module.
 */
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { list_machines } from '../../machines/data.ts';
import { backend_card_state, read_card_account } from '../backend_state.ts';
import { datetime_json } from '../snapshot/presentation.ts';
import type {
  BackendUsageOutcome,
  BackendUsageWindow,
  CachedBackendUsage,
  FailedBackendUsage,
} from './contracts.ts';
import { remaining_percent } from './logic/windows.ts';
import { usage_refresh_pair_key, type UsageRefreshView } from './refresh_run.ts';

export interface UsageAccount {
  /** Stable while the account stays signed in: the driver and the email, or the sign-in's own. */
  readonly account_key: string;
  readonly backend_key: BackendInstanceId;
  /** Usually an email. Null when no card or reading named one. */
  readonly account_label: string | null;
  /** The plan the provider names, such as `Max`. Null when it names none. */
  readonly plan: string | null;
  /** When the freshest figures were read. Null: no figures yet. */
  readonly observed_at: Date | null;
  readonly windows: readonly BackendUsageWindow[];
  /** A refresh is asking at least one machine for this account now. */
  readonly checking: boolean;
  /** Every machine's newest attempt for this account failed. The newest failure. */
  readonly failure: FailedBackendUsage | null;
}
export interface UsageAccounts {
  readonly accounts: readonly UsageAccount[];
  readonly refresh: {
    readonly running: boolean;
    /** Accounts whose machines the running refresh still waits for. */
    readonly accounts_checking: number;
    /** Accounts the running refresh asks for. */
    readonly accounts_in_run: number;
  };
}

/** Only an email names one account wherever it signs in. Any other label stays its machine's. */
function account_key(backend_key: string, machine_id: string, label: string | null): string {
  return label?.includes('@')
    ? JSON.stringify([backend_key, label.trim().toLowerCase()])
    : JSON.stringify([backend_key, null, machine_id]);
}
/** Claude's card says `max plan via claude.ai`. The plan is the word before `plan`. */
function plan_of(detail: string | null): string | null {
  const plan = /^\s*(\S+)\s+plan\b/i.exec(detail ?? '')?.[1];
  return plan ? plan[0]!.toUpperCase() + plan.slice(1) : null;
}

interface Building {
  account_key: string;
  backend_key: BackendInstanceId;
  account_label: string | null;
  detail: string | null;
  figures: CachedBackendUsage | null;
  checking: boolean;
  /** One per machine. Null means the machine has no failure for this account. */
  failures: (FailedBackendUsage | null)[];
}

/**
 * Figures and failures each belong to the account checked at the time.
 * Only a refresh in progress follows the machine's current sign-in.
 */
export function read_usage_accounts(sql: ReadSql, run: UsageRefreshView | null): UsageAccounts {
  const state = backend_card_state(sql);
  const machines = new Set(list_machines(sql).map((machine) => machine.machine_id));
  const pairs = sql
    .all<{ machine_id: string; backend_key: string }>(
      'SELECT machine_id,backend_key FROM machine_backend_state WHERE usage_json IS NOT NULL',
    )
    .filter((pair) => machines.has(pair.machine_id));
  const seen = new Set(pairs.map((pair) => usage_refresh_pair_key(pair)));
  for (const pair of run?.members ?? [])
    if (!seen.has(usage_refresh_pair_key(pair)) && machines.has(pair.machine_id)) pairs.push(pair);
  const building = new Map<string, Building>();
  const entry = (backend_key: string, machine_id: string, label: string | null) => {
    const key = account_key(backend_key, machine_id, label);
    let value = building.get(key);
    if (value === undefined) {
      value = {
        account_key: key,
        backend_key: backend_key as BackendInstanceId,
        account_label: label?.trim() || null,
        detail: null,
        figures: null,
        checking: false,
        failures: [],
      };
      building.set(key, value);
    }
    return value;
  };
  for (const { machine_id, backend_key } of pairs) {
    const key = backend_key as BackendInstanceId;
    const card = read_card_account(sql, machine_id, key);
    const figures = state.read_usage(key, machine_id);
    const failure = state.read_failed_usage(key, machine_id);
    const pending = run?.pending.has(usage_refresh_pair_key({ machine_id, backend_key })) ?? false;
    const current = entry(
      backend_key,
      machine_id,
      card?.account_label ?? figures?.account_label ?? failure?.account_label ?? null,
    );
    current.detail ??= card?.account_detail ?? null;
    current.checking ||= pending;
    const failed_account = failure && entry(backend_key, machine_id, failure.account_label);
    failed_account?.failures.push(failure);
    if (failed_account !== current) current.failures.push(null);
    if (figures === null) continue;
    const owner =
      figures.account_label === null
        ? current
        : entry(backend_key, machine_id, figures.account_label);
    if (owner.figures === null || figures.observed_at > owner.figures.observed_at) {
      owner.figures = figures;
      if (figures.account_detail !== null) owner.detail = figures.account_detail;
    }
  }
  const accounts = [...building.values()].map((value): UsageAccount => {
    const { failures } = value;
    const failed =
      failures.length > 0 && failures.every((failure) => failure !== null)
        ? failures.reduce((newest, failure) =>
            failure.failed_at > newest.failed_at ? failure : newest,
          )
        : null;
    return {
      account_key: value.account_key,
      backend_key: value.backend_key,
      account_label: value.account_label,
      plan: plan_of(value.detail),
      observed_at: value.figures?.observed_at ?? null,
      windows: value.figures?.windows ?? [],
      checking: value.checking,
      failure: failed,
    };
  });
  const in_run = new Set(
    (run?.members ?? []).flatMap((pair) => {
      const account = account_of_pair(sql, accounts, pair.machine_id, pair.backend_key);
      return account ? [account.account_key] : [];
    }),
  );
  return {
    accounts,
    refresh: {
      running: run !== null && run.members.length > 0,
      accounts_checking: accounts.filter((account) => account.checking).length,
      accounts_in_run: in_run.size,
    },
  };
}

function account_of_pair(
  sql: ReadSql,
  accounts: readonly UsageAccount[],
  machine_id: string,
  backend_key: string,
): UsageAccount | null {
  const key = backend_key as BackendInstanceId;
  const state = backend_card_state(sql);
  const label =
    read_card_account(sql, machine_id, key)?.account_label ??
    state.read_usage(key, machine_id)?.account_label ??
    state.read_failed_usage(key, machine_id)?.account_label ??
    null;
  const wanted = account_key(backend_key, machine_id, label);
  return accounts.find((account) => account.account_key === wanted) ?? null;
}

/** The account that one machine's backend signs in to now, as the popover shows it. */
export function read_machine_usage_account(
  sql: ReadSql,
  run: UsageRefreshView | null,
  machine_id: string,
  backend_key: BackendInstanceId,
): UsageAccount | null {
  return account_of_pair(sql, read_usage_accounts(sql, run).accounts, machine_id, backend_key);
}

const FAILURE_WORDS: Record<Exclude<BackendUsageOutcome, 'succeeded'>, string> = {
  unauthenticated: 'not signed in',
  failed: 'the provider did not answer',
  unavailable: 'the machine is unavailable',
};
export function usage_failure_json(failure: FailedBackendUsage) {
  return {
    outcome: failure.outcome,
    /** A short reason for a line such as `Couldn't refresh · not signed in`. */
    reason: FAILURE_WORDS[failure.outcome],
    detail: failure.detail,
    failed_at: datetime_json(failure.failed_at),
  };
}

/** `GET /api/conversation/usage/accounts`, in the server's backend order. */
export function usage_accounts_json(value: UsageAccounts, backend_ids: readonly string[]) {
  const order = (key: string) => {
    const index = backend_ids.indexOf(key);
    return index === -1 ? backend_ids.length : index;
  };
  const accounts = [...value.accounts].sort(
    (left, right) =>
      order(left.backend_key) - order(right.backend_key) ||
      (left.account_label ?? '').localeCompare(right.account_label ?? '') ||
      left.account_key.localeCompare(right.account_key),
  );
  const newest = accounts.reduce<Date | null>(
    (latest, account) =>
      account.observed_at !== null && (latest === null || account.observed_at > latest)
        ? account.observed_at
        : latest,
    null,
  );
  return {
    refresh: value.refresh,
    /** The freshest figures of any account: the page's one observed time. */
    observed_at: newest === null ? null : datetime_json(newest),
    accounts: accounts.map((account) => ({
      account_key: account.account_key,
      backend_key: account.backend_key,
      account_label: account.account_label,
      plan: account.plan,
      observed_at: account.observed_at === null ? null : datetime_json(account.observed_at),
      windows: account.windows.map((window) => ({
        id: window.id,
        kind: window.kind,
        label: window.label,
        used_percent: window.used_percent,
        remaining_percent: remaining_percent(window.used_percent),
        resets_at: window.resets_at === null ? null : datetime_json(window.resets_at),
        model_scope: window.model_scope,
      })),
      checking: account.checking,
      failure: account.failure === null ? null : usage_failure_json(account.failure),
    })),
  };
}
