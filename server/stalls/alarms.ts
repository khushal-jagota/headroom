import {
  NOTIFICATION_DESTINATIONS,
  ticket_destination,
} from '../notifications/logic/destinations.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type {
  APNsAdapter,
  APNsDevice,
  NotificationIntent,
  PendingAPNsDelivery,
  PushSubscription,
  WebPushAdapter,
  WebPushIdentity,
} from '../notifications/contracts.ts';
import type { TrackedWaitKind } from './contracts.ts';

export const CHIEF_MESSAGE_TIMEOUT_SECONDS = 10;
export const CHIEF_MESSAGE_PREFIX = '[Panels watchdog]';
export const STALL_ALARM_PUSH_TAG = 'panels-stall-alarm';
export const KIND_SENTENCES: Readonly<Record<TrackedWaitKind, string>> = {
  machine_items_not_moving: "the machine's events are not reaching the home",
  machine_command_unfetched: 'the machine has not fetched a command',
  machine_stop_unproven: 'a stop on the machine is not confirmed',
  machine_replacement_pending:
    "the restarted machine has not finished sending this conversation's events",
  machine_turn_silent: 'a turn on the machine has gone silent',
  machine_lease_failing: "the machine's leases are not accepted",
  machine_item_still_saving: 'an event from the machine is still saving',
  vps_save_retrying: 'a conversation save keeps failing',
  vps_save_failed: 'a save failed for good, so Panels stopped this work until a restart',
  machine_cancel_retirement: 'retiring an agent on the machine after a failed cancel is stuck',
  vps_replacement_retiring:
    "ending the restarted machine's interrupted turn and sending its recovery prompt is stuck",
};
export interface StallAlarm {
  alarm_key: string;
  text: string;
  ticket_id: string | null;
}
export interface PushTargets {
  web_push_identity: WebPushIdentity | null;
  subscriptions: readonly PushSubscription[];
  apns_devices: readonly APNsDevice[];
}
/** Every device the owner enabled, for a Panels alarm that has no attention edge. */
export function read_push_targets(sql: ReadSql): PushTargets {
  const web_push_identity =
    sql.get<WebPushIdentity>(
      'SELECT private_key,public_key FROM notification_web_push_identity WHERE singleton=1',
    ) ?? null;
  const subscriptions = sql.all<PushSubscription>(`
    SELECT subscription_id,endpoint,p256dh,auth FROM notification_push_subscriptions
    WHERE disabled_at IS NULL ORDER BY created_at,subscription_id
  `);
  const apns_devices = sql.all<APNsDevice>(`
    SELECT device_id,device_token,bundle_id,environment,registration_version,updated_at
    FROM notification_apns_devices ORDER BY created_at,device_id
  `);
  return { web_push_identity, subscriptions, apns_devices };
}
export function since_utc(at_ms: number): string {
  return new Date(at_ms).toISOString().slice(11, 16);
}
export function stall_text(value: {
  kind: TrackedWaitKind;
  conversation_id: string | null;
  ticket_title: string | null;
  detail: string;
  stalled_since_ms: number;
}): string {
  const subject =
    value.ticket_title !== null
      ? `Ticket "${value.ticket_title}" (conversation ${value.conversation_id})`
      : value.conversation_id !== null
        ? `Conversation ${value.conversation_id}`
        : 'Panels';
  return `${subject}: ${KIND_SENTENCES[value.kind]}. ${value.detail}, since ${since_utc(value.stalled_since_ms)} UTC.`;
}
export function push_intent(alarms: readonly StallAlarm[]): NotificationIntent {
  const first = alarms[0]!;
  let body = first.text;
  if (alarms.length > 1) body += ` And ${alarms.length - 1} more.`;
  const route =
    alarms.length === 1 && first.ticket_id !== null
      ? ticket_destination(first.ticket_id)
      : NOTIFICATION_DESTINATIONS.exact.home;
  return { title: 'Panels: work stalled', body, route, tag: STALL_ALARM_PUSH_TAG, reply: null };
}
export async function send_push(
  intent: NotificationIntent,
  targets: PushTargets,
  options: {
    web_push: WebPushAdapter;
    apns: APNsAdapter | null;
    origin: string | null;
    now_s: number;
    /** Names another Panels push in its log lines and its native delivery. */
    source?: { label: string; subject_id: string; notification_type: string };
  },
): Promise<number> {
  const source = options.source ?? {
    label: 'stall alarm',
    subject_id: 'stall',
    notification_type: 'stall_alarm',
  };
  let delivered = 0;
  if (targets.web_push_identity) {
    for (const subscription of targets.subscriptions) {
      const result = await options.web_push.send(subscription, intent, targets.web_push_identity, {
        subject: options.origin ?? 'https://localhost',
      });
      if (result.delivered) delivered++;
      else console.warn('%s web push failed: %s', source.label, result.error);
    }
  }
  if (options.apns && options.origin) {
    for (const device of targets.apns_devices) {
      const delivery: PendingAPNsDelivery = {
        edge: {
          subject_kind: 'panels',
          subject_id: source.subject_id,
          notification_type: source.notification_type,
          generation: 1,
        },
        device,
        intent,
        attempts: 0,
        created_at: options.now_s,
      };
      const result = await options.apns.send(delivery, {
        server_url: options.origin,
        now: options.now_s,
      });
      if (result.delivered) delivered++;
      else console.warn('%s native push failed: %s', source.label, result.error);
    }
  }
  return delivered;
}
export async function message_chief(text: string, server_url: string): Promise<boolean> {
  const controller = new AbortController();
  const network_read = async <T>(read: () => Promise<T>): Promise<T> => {
    const timer = setTimeout(() => controller.abort(), CHIEF_MESSAGE_TIMEOUT_SECONDS * 1000);
    try {
      return await read();
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const response = await network_read(() =>
      fetch(server_url.replace(/\/$/, '') + '/api/messages/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          target: { kind: 'chief', id: 'chief' },
          message: `${CHIEF_MESSAGE_PREFIX} ${text}`,
          mode: 'steer',
        }),
        redirect: 'manual',
        signal: controller.signal,
      }),
    );
    let body: unknown = null;
    if (response.ok && response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          const { value, done } = await network_read(() => reader.read());
          if (done) break;
          chunks.push(value);
        }
      } finally {
        await reader
          .cancel()
          .catch((error: unknown) => console.warn('stall alarm response cancel failed', error));
        reader.releaseLock();
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } else await response.body?.cancel();
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      'error' in body ||
      ('fate' in body && body.fate === 'refused')
    )
      return false;
    return true;
  } catch (error) {
    console.warn('stall alarm could not reach the Chief', error);
    return false;
  } finally {
    controller.abort();
  }
}
