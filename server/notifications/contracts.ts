import type { Principal } from '../core/contracts.ts';
export const TICKET_NOTIFICATION_SUBJECT_KEY = 'tickets';
export const MANAGER_NOTIFICATION_SUBJECT_KEY = 'managers';
export const PANELS_NOTIFICATION_SUBJECT_KEY = 'panels';
export const STALL_ALARM_NOTIFICATION_TYPE = 'stall_alarm';
export const BACKUP_FAILED_NOTIFICATION_TYPE = 'backup_failed';
export interface NotificationType {
  id: string;
  label: string;
  description: string;
  default_enabled: boolean;
}
export interface NotificationSubject {
  key: string;
  label: string;
  principal_kind: Principal['kind'] | null;
  notification_type_ids: readonly string[];
}
export const NOTIFICATION_TYPES: readonly NotificationType[] = [
  {
    id: 'awaiting_reply',
    label: 'Message',
    description: 'An unread message needs your reply.',
    default_enabled: true,
  },
  {
    id: 'awaiting_answer',
    label: 'Needs an answer',
    description: 'A worker is waiting on an answer only you can give.',
    default_enabled: true,
  },
  {
    id: 'awaiting_approval',
    label: 'Needs approval',
    description: 'A Ticket has a proposal waiting for your decision.',
    default_enabled: true,
  },
  {
    id: 'assigned',
    label: 'Paired',
    description: 'You and the Worker share a Paired stage.',
    default_enabled: true,
  },
  {
    id: 'errored',
    label: 'Error',
    description: 'A worker turn or Ticket failed and needs attention.',
    default_enabled: true,
  },
  {
    id: 'stall_alarm',
    label: 'Stalled work',
    description: 'Panels work stopped moving and needs a look.',
    default_enabled: true,
  },
  {
    id: 'backup_failed',
    label: 'Backup failed',
    description: 'A backup found damage in the database and needs a look.',
    default_enabled: true,
  },
];
export const NOTIFICATION_TYPE_BY_ID = new Map(NOTIFICATION_TYPES.map((item) => [item.id, item]));
export const NOTIFICATION_SUBJECTS: readonly NotificationSubject[] = [
  {
    key: 'tickets',
    label: 'Tickets',
    principal_kind: 'ticket',
    notification_type_ids: [
      'awaiting_reply',
      'awaiting_answer',
      'awaiting_approval',
      'assigned',
      'errored',
    ],
  },
  {
    key: 'chief_of_staff',
    label: 'Chief of Staff',
    principal_kind: 'chief',
    notification_type_ids: ['awaiting_reply', 'awaiting_answer', 'errored'],
  },
  {
    key: 'managers',
    label: 'Managers',
    principal_kind: 'manager',
    notification_type_ids: ['awaiting_reply', 'awaiting_answer', 'errored'],
  },
  {
    key: 'panels',
    label: 'Panels',
    principal_kind: null,
    notification_type_ids: ['stall_alarm', 'backup_failed'],
  },
];
export function notification_preference_is_valid(
  subject_key: string,
  notification_type: string,
): boolean {
  return !!NOTIFICATION_SUBJECTS.find(
    (item) => item.key === subject_key,
  )?.notification_type_ids.includes(notification_type);
}
export interface EdgeKey {
  subject_kind: string;
  subject_id: string;
  notification_type: string;
  generation: number;
}
export interface AttentionEdge {
  key: EdgeKey;
  subject: Principal;
  subject_label: string;
  occurred_at: number;
  message?: NotificationMessage | null;
  stage_label?: string | null;
}
export interface NotificationReply {
  conversation_id: string;
  message_id: string;
  recipient_kind: string;
  recipient_id: string;
}
export interface NotificationMessage {
  sender_label: string;
  preview: string;
  reply: NotificationReply | null;
}
export interface NotificationIntent {
  title: string;
  body: string;
  route: string;
  tag: string;
  reply: NotificationReply | null;
}
export interface PushSubscription {
  subscription_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}
export interface PendingDelivery {
  edge: EdgeKey;
  subscription: PushSubscription;
  intent: NotificationIntent;
  attempts: number;
}
export interface WebPushIdentity {
  private_key: string;
  public_key: string;
}
export interface WebPushResult {
  delivered: boolean;
  expired?: boolean;
  error?: string | null;
}
export interface APNsConfig {
  key_path: string;
  key_id: string;
  team_id: string;
  bundle_ids: readonly string[];
}
export interface APNsDevice {
  device_id: string;
  device_token: string;
  bundle_id: string;
  environment: 'development' | 'production';
  registration_version: number;
  updated_at: number;
}
export interface PendingAPNsDelivery {
  edge: EdgeKey;
  device: APNsDevice;
  intent: NotificationIntent;
  attempts: number;
  created_at: number;
}
export interface APNsResult {
  status?: number;
  failure_category?: 'timeout' | 'transport' | 'rejected' | 'configuration';
  delivered: boolean;
  dead_token?: boolean;
  retryable?: boolean;
  error?: string | null;
  invalidated_at_ms?: number | null;
}
export interface WebPushAdapter {
  send(
    subscription: PushSubscription,
    intent: NotificationIntent,
    identity: WebPushIdentity,
    options: { subject: string },
  ): Promise<WebPushResult>;
}
/** One push to the Review Live Activity. The token is a start token or an update token. */
export interface LiveActivityPush {
  token: string;
  bundle_id: string;
  environment: APNsDevice['environment'];
  payload: Buffer;
}
export interface APNsAdapter {
  send(
    delivery: PendingAPNsDelivery,
    options: { server_url: string; now: number },
  ): Promise<APNsResult>;
  send_live_activity(push: LiveActivityPush, options: { now: number }): Promise<APNsResult>;
  close(): void | Promise<void>;
}

/** Review ActivityKit wire contract. Revisions belong to a device registration. */
export interface PhoneReviewActivity {
  id: string;
  generation: number | null;
  state: 'active' | 'stale' | 'pending' | 'ended' | 'dismissed';
}
export interface LiveActivityReport {
  push_to_start_token?: string | null;
  update_token?: string | null;
  registration_version?: number;
  revision?: number;
  observed_generation?: number;
  activities?: PhoneReviewActivity[];
  selected_activity_id?: string | null;
}
export interface ReviewCardSummary {
  key: string;
  title: string;
  /** The owner's shared skip holds this card, and it shows nothing newer. */
  skipped: boolean;
}
/**
 * The activity's `content-state`. `count` is every card, so a phone build that reads only
 * `count` still shows a true total. `skipped` is the part of it that is skipped.
 */
export interface ReviewActivityContent {
  count: number;
  skipped: number;
  arrivedTitle?: string;
}
export type LiveActivityPhase = 'unknown' | 'clear' | 'starting' | 'active' | 'ending';
export interface ActivityDeviceState {
  push_to_start_token: string | null;
  update_token: string | null;
  started_at: number | null;
  last_cards: string[] | null;
  generation: number;
  state_version: number;
  phase: LiveActivityPhase;
  can_start: boolean;
  pending_attempt_id: number | null;
  last_attempt_at: number | null;
}
export interface LiveActivityDevice extends ActivityDeviceState {
  device_id: string;
  bundle_id: string;
  environment: APNsDevice['environment'];
  registration_version: number;
}
export interface LiveActivityPlan {
  kind: 'start' | 'update' | 'end';
  token: string;
  content: ReviewActivityContent;
  generation: number;
}
export interface LiveActivityReservation {
  device_id: string;
  generation: number;
  state_version: number;
  attempt_id: number;
  registration_version: number;
  plan: LiveActivityPlan;
  cards: string[];
}
