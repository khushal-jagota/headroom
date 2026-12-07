import type { TransactionSql, ReadSql } from '../core/database/contracts.ts';
import { notice_after_commit } from '../core/database/index.ts';
import { ATTENTION_CHANGED } from '../core/changes/index.ts';
import type {
  APNsDevice,
  APNsResult,
  LiveActivityDevice,
  LiveActivityPhase,
  LiveActivityReport,
  LiveActivityReservation,
  ReviewCardSummary,
} from './contracts.ts';
import { newest_review_activity, plan_live_activity, shown_card } from './logic/live_activity.ts';
import { LIVE_ACTIVITY_HISTORY_LIMIT, LIVE_ACTIVITY_HISTORY_SECONDS } from './config.ts';

const DEVICE_SELECT = `SELECT a.*,d.bundle_id,d.environment,d.registration_version
 FROM notification_live_activities a JOIN notification_apns_devices d USING(device_id)`;
type DeviceRow = Omit<LiveActivityDevice, 'last_cards' | 'can_start'> & {
  last_cards_json: string | null;
  report_registration_version: number;
  report_revision: number;
  selected_activity_id: string | null;
};
function decode(row: DeviceRow): LiveActivityDevice {
  return {
    ...row,
    last_cards: row.last_cards_json === null ? null : (JSON.parse(row.last_cards_json) as string[]),
    can_start:
      row.phase === 'clear' && row.report_registration_version === row.registration_version,
  };
}
function prune_history(sql: TransactionSql, now: number): void {
  sql.run(
    'DELETE FROM notification_live_activity_events WHERE occurred_at<? OR event_id IN (SELECT event_id FROM notification_live_activity_events ORDER BY event_id DESC LIMIT -1 OFFSET ?)',
    [now - LIVE_ACTIVITY_HISTORY_SECONDS, LIVE_ACTIVITY_HISTORY_LIMIT],
  );
}

/** Old clients can refresh tokens but cannot establish that the phone is clear. */
export function register_live_activity(
  sql: TransactionSql,
  device: { device_token: string; bundle_id: string; environment: APNsDevice['environment'] },
  report: LiveActivityReport,
  now: number,
): { registered: boolean; applied: boolean; generation: number } {
  const registered = sql.get<{ device_id: string; registration_version: number }>(
    'SELECT device_id,registration_version FROM notification_apns_devices WHERE owner_id=? AND device_token=? AND bundle_id=? AND environment=?',
    ['owner', device.device_token, device.bundle_id, device.environment],
  );
  if (!registered) return { registered: false, applied: false, generation: 0 };
  // A report or a new token can make a Live Activity push due, so the push loop wakes for it.
  notice_after_commit(sql, ATTENTION_CHANGED);
  sql.run(
    'INSERT INTO notification_live_activities(device_id,updated_at) VALUES (?,?) ON CONFLICT(device_id) DO NOTHING',
    [registered.device_id, now],
  );
  const row = sql.get<DeviceRow>(`${DEVICE_SELECT} WHERE a.device_id=?`, [registered.device_id])!;
  const modern =
    report.activities !== undefined &&
    report.registration_version !== undefined &&
    report.revision !== undefined &&
    report.observed_generation !== undefined;
  if (!modern) {
    if (row.report_registration_version === 0) {
      sql.run(
        `UPDATE notification_live_activities SET
        push_to_start_token=CASE WHEN ? THEN ? ELSE push_to_start_token END,
        update_token=CASE WHEN ? THEN ? ELSE update_token END,
        state_version=state_version+1,updated_at=? WHERE device_id=?`,
        [
          report.push_to_start_token !== undefined ? 1 : 0,
          report.push_to_start_token ?? null,
          report.update_token !== undefined ? 1 : 0,
          report.update_token ?? null,
          now,
          row.device_id,
        ],
      );
    }
    return { registered: true, applied: false, generation: row.generation };
  }
  const activities = report.activities!;
  const inventory = JSON.stringify(
    activities.map(({ id, generation, state }) => ({ id, generation, state })),
  );
  const applied =
    report.registration_version === row.registration_version &&
    (row.report_registration_version !== row.registration_version ||
      report.revision! > row.report_revision);
  sql.run(
    `INSERT INTO notification_live_activity_events
    (device_id,generation,kind,occurred_at,count,outcome,registration_version,revision,inventory_json,has_update_token,has_push_to_start_token)
    VALUES (?,?,'report',?,?,?,?,?,?,?,?)`,
    [
      row.device_id,
      report.observed_generation!,
      now,
      activities.length,
      applied ? 'applied' : 'stale',
      report.registration_version!,
      report.revision!,
      inventory,
      report.update_token ? 1 : 0,
      report.push_to_start_token ? 1 : 0,
    ],
  );
  prune_history(sql, now);
  if (!applied) return { registered: true, applied: false, generation: row.generation };
  const newest = newest_review_activity(activities);
  // The phone selects by generation too. Do not bind a token to a different activity.
  const selected = newest !== null && newest.id === report.selected_activity_id ? newest : null;
  let phase: LiveActivityPhase = row.phase;
  let token = row.update_token;
  let started_at = row.started_at;
  let selected_id = row.selected_activity_id;
  let generation = row.generation;
  let last_cards: string | null = row.last_cards_json;
  if (
    selected !== null &&
    ((selected.generation === null && row.generation === 0) ||
      (selected.generation !== null && selected.generation >= row.generation))
  ) {
    generation = selected.generation ?? row.generation;
    const same = selected.id === row.selected_activity_id && generation === row.generation;
    phase = same && row.phase === 'ending' ? 'ending' : 'active';
    // An inventory can arrive before this launch receives the same activity's token.
    token = report.update_token ?? (same ? row.update_token : null);
    selected_id = selected.id;
    started_at =
      same || (generation === row.generation && row.phase === 'starting')
        ? (row.started_at ?? now)
        : now;
    if (!same || token !== row.update_token) last_cards = null;
  } else if (
    activities.every((a) => a.state === 'dismissed') &&
    report.observed_generation! >= row.generation &&
    !(row.phase === 'starting' && row.pending_attempt_id !== null)
  ) {
    phase = 'clear';
    token = null;
    started_at = null;
    selected_id = null;
    last_cards = null;
  } else if (activities.length > 0) {
    // Retained/older activities still need cleanup on the phone. They never authorize a start.
    if (row.phase === 'clear') phase = 'unknown';
  }
  sql.run(
    `UPDATE notification_live_activities SET push_to_start_token=CASE WHEN ? THEN ? ELSE push_to_start_token END,
    update_token=?,started_at=?,last_cards_json=?,generation=?,phase=?,selected_activity_id=?,
    inventory_json=?,report_registration_version=?,report_revision=?,state_version=state_version+1,updated_at=? WHERE device_id=?`,
    [
      report.push_to_start_token !== undefined ? 1 : 0,
      report.push_to_start_token ?? null,
      token,
      started_at,
      last_cards,
      generation,
      phase,
      selected_id,
      inventory,
      report.registration_version!,
      report.revision!,
      now,
      row.device_id,
    ],
  );
  return { registered: true, applied: true, generation };
}

export function live_activity_devices(sql: ReadSql): LiveActivityDevice[] {
  return sql
    .all<DeviceRow>(
      `${DEVICE_SELECT} WHERE a.push_to_start_token IS NOT NULL OR a.update_token IS NOT NULL ORDER BY a.device_id`,
    )
    .map(decode);
}

/** Re-read and reserve in the writer before any asynchronous APNs operation. */
export function reserve_live_activity(
  sql: TransactionSql,
  device_id: string,
  cards: readonly ReviewCardSummary[],
  now: number,
): LiveActivityReservation | null {
  const row = sql.get<DeviceRow>(`${DEVICE_SELECT} WHERE a.device_id=?`, [device_id]);
  if (!row) return null;
  const plan = plan_live_activity(decode(row), cards, now);
  if (!plan) return null;
  sql.run(
    `INSERT INTO notification_live_activity_events
    (device_id,generation,kind,occurred_at,count,outcome,registration_version)
    VALUES (?,?,?,?,?,'pending',?)`,
    [device_id, plan.generation, plan.kind, now, cards.length, row.registration_version],
  );
  const attempt_id = sql.get<{ id: number }>('SELECT last_insert_rowid() AS id')!.id;
  sql.run(
    `UPDATE notification_live_activities SET generation=?,state_version=state_version+1,
    phase=?,started_at=?,pending_attempt_id=?,last_attempt_at=?,updated_at=? WHERE device_id=?`,
    [
      plan.generation,
      plan.kind === 'start' ? 'starting' : plan.kind === 'end' ? 'ending' : row.phase,
      plan.kind === 'start' ? now : row.started_at,
      attempt_id,
      now,
      now,
      device_id,
    ],
  );
  prune_history(sql, now);
  return {
    device_id,
    generation: plan.generation,
    state_version: row.state_version + 1,
    registration_version: row.registration_version,
    attempt_id,
    plan,
    cards: cards.map(shown_card),
  };
}

/** Always record the attempt outcome. Only its unchanged reservation can change activity state. */
export function finish_live_activity(
  sql: TransactionSql,
  reservation: LiveActivityReservation,
  result: APNsResult,
  now: number,
): void {
  const { device_id, generation, state_version, attempt_id, registration_version, plan } =
    reservation;
  sql.run(
    `UPDATE notification_live_activity_events SET outcome=?,completed_at=?,apns_status=?,failure_category=? WHERE event_id=?`,
    [
      result.delivered ? 'accepted' : 'failed',
      now,
      result.status ?? null,
      result.delivered
        ? null
        : (result.failure_category ?? (result.dead_token ? 'dead_token' : 'transport')),
      attempt_id,
    ],
  );
  // Append completion too: event order distinguishes a report before/after a same-second result.
  sql.run(
    `INSERT INTO notification_live_activity_events
    (device_id,generation,kind,occurred_at,completed_at,count,outcome,apns_status,failure_category,registration_version,attempt_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [
      device_id,
      generation,
      `${plan.kind}_result`,
      now,
      now,
      plan.content.count,
      result.delivered ? 'accepted' : 'failed',
      result.status ?? null,
      result.delivered
        ? null
        : (result.failure_category ?? (result.dead_token ? 'dead_token' : 'transport')),
      registration_version,
      attempt_id,
    ],
  );
  // A phone report, new registration, or later generation invalidates this result, including failures.
  if (result.delivered) {
    sql.run(
      `UPDATE notification_live_activities SET last_cards_json=?,last_attempt_at=?,updated_at=?
      WHERE device_id=? AND generation=? AND state_version=? AND EXISTS (SELECT 1 FROM notification_apns_devices d WHERE d.device_id=? AND d.registration_version=?)`,
      [
        JSON.stringify(reservation.cards),
        plan.kind === 'end' ? now : null,
        now,
        device_id,
        generation,
        state_version,
        device_id,
        registration_version,
      ],
    );
  } else if (result.dead_token) {
    const column = plan.kind === 'start' ? 'push_to_start_token' : 'update_token';
    sql.run(
      `UPDATE notification_live_activities SET ${column}=NULL,updated_at=? WHERE device_id=? AND generation=? AND state_version=? AND ${column}=? AND EXISTS (SELECT 1 FROM notification_apns_devices d WHERE d.device_id=? AND d.registration_version=?)`,
      [now, device_id, generation, state_version, plan.token, device_id, registration_version],
    );
  }
  sql.run(
    'UPDATE notification_live_activities SET pending_attempt_id=NULL WHERE device_id=? AND pending_attempt_id=?',
    [device_id, attempt_id],
  );
  prune_history(sql, now);
}

/** A process restart leaves delivery uncertain, not permission for another start. */
export function reconcile_live_activity_attempts(sql: TransactionSql, now: number): void {
  sql.run(
    "UPDATE notification_live_activity_events SET outcome='unknown',completed_at=?,failure_category='server_restart' WHERE outcome='pending'",
    [now],
  );
  sql.run(
    'UPDATE notification_live_activities SET pending_attempt_id=NULL WHERE pending_attempt_id IS NOT NULL',
  );
  prune_history(sql, now);
}

/** Bounded, token-free diagnostics. The route requires authenticated owner access. */
export function live_activity_history(sql: ReadSql): unknown[] {
  return sql.all(
    'SELECT * FROM notification_live_activity_events ORDER BY event_id DESC LIMIT 200',
  );
}
