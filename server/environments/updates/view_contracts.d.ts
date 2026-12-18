/** Shared update view contracts. These types have no server runtime dependencies. */
import type {
  ClientCompatibility,
  ClientIdentity,
} from '../../client_versions/view_contracts.d.ts';
export type UpdateState =
  'not_checked' | 'check_unavailable' | 'up_to_date' | 'available' | 'updating' | 'failed';
export type UpdateAction = 'update' | 'retry';

export type UpdateAttemptState = 'preparing' | 'installing' | 'done' | 'failed';

export interface MachineUpdateState {
  attempt_id: string | null;
  machine_id: string;
  name: string;
  platform: string;
  present: boolean;
  build_id: string | null;
  target_build_id: string | null;
  changed: boolean;
  state: 'current' | 'available' | 'waiting' | 'updating' | 'failed' | 'unavailable';
  request_id: string | null;
  detail: string | null;
  can_retry: boolean;
}
export interface UpdateInterruption {
  stops_agents: boolean;
  agents: readonly string[];
  machine_ids: readonly string[];
}
/** The steps of a server update that its status can name, in the order they run. */
export type ServerUpdateStep = 'backup' | 'pausing' | 'restarting';
export interface UpdateAttemptView {
  attempt_id: string;
  from_sha: string;
  to_sha: string;
  state: UpdateAttemptState;
  completed_at?: string | null;
  detail: string | null;
  deadline_at: string | null;
  /** When the owner pressed Update. The take-over counts its time from here. */
  started_at?: string;
  /** What the server update is doing now, while it runs, or null. Older servers omit it. */
  step?: ServerUpdateStep | null;
  interruption: UpdateInterruption | null;
  /** The installer tried to restore the previous release and could not verify it. */
  rollback_failed?: boolean;
  /** The owner's confirmation that this attempt carries, or null for a historical attempt.
   *  Older servers omit it. A Mac app acts only on an attempt that carries one. */
  confirmation?: UpdateConfirmation | null;
}
/**
 * What one owner confirmation covers: the server, the selected machines, and each Mac app.
 * The target build is the attempt's `to_sha`.
 */
export interface UpdateConfirmation {
  /** The device that confirmed, from its `X-Panels-Client` header, or null without one.
   *  It names the device. It grants nothing. */
  client: Pick<ClientIdentity, 'kind' | 'device_id' | 'version'> | null;
  /** The confirmation covers each Mac app of this server. */
  mac: boolean;
  /** After this time no Mac app starts its update from the confirmation. */
  expires_at: string;
  /** The machines that the confirmation selected, with the build that each must reach. */
  machines: readonly Pick<MachineUpdateState, 'machine_id' | 'target_build_id'>[];
  /** The Mac app bridge that the target release needs, or null when the release names none. */
  minimum_bridge_version: number | null;
}

/** One machine row on the update card, with the words for its state. */
export interface UpdateCardMachine extends MachineUpdateState {
  label: string;
}
/** What the update card says. The server builds it, and every client draws it. */
export interface UpdateCardView {
  title: string;
  tone: 'changing' | 'settled' | 'wrong' | 'done';
  detail: string | null;
  /** The press the server allows now, or null. */
  action: { label: string; does: 'install' | 'retry' } | null;
  /** An update in progress draws a progress track. */
  track: boolean;
  /** What this update does to running agents, or null when no update is in question. */
  impact: { sentence: string; agents: readonly string[] } | null;
  /** Devices that need their own update first. */
  warnings: readonly string[];
  machines: readonly UpdateCardMachine[];
  /** The redesigned views. Older clients still draw the fields above. */
  experience?: UpdateCardExperience;
}
export interface UpdateCardExperience {
  copy: {
    confirm: { title: string; lead: string; interruption: string; cancel: string; action: string };
    updating: { title: string; lead: string };
    late: { title: string; lead: string };
    /** Older servers omit it. */
    done?: { title: string; lead: string };
    failed: {
      title: string;
      restored: string;
      /** Older servers omit it. */
      not_restored?: string;
      retry: string;
      continue: string;
      card: string;
      row: string;
    };
    current: string;
    phone: { update: string; behind: string; testflight: string };
  };
  failure: { detail: string | null; previous_version_available: boolean } | null;
  machine_failure: {
    title: string;
    phone_title: string;
    phone_lead: string;
    can_retry: boolean;
  } | null;
}
/** The facts the card is built from: the `GET /api/updates` body without its card. */
export interface UpdateCardFacts {
  state: UpdateState;
  allowed_actions: readonly UpdateAction[];
  available: { app_sha: string; compatibility?: ClientCompatibility } | null;
  attempt: UpdateAttemptView | null;
  app_sha: string;
  detail: string | null;
  interruption: UpdateInterruption;
  machines: readonly MachineUpdateState[];
  available_machines: readonly MachineUpdateState[];
  client_versions: readonly ClientIdentity[];
  writes_admitted?: boolean;
}
/** The `GET /api/updates` body. */
export interface UpdateStatusView extends UpdateCardFacts {
  /** The server admits ordinary writes, including conversation sends. */
  writes_admitted: boolean;
  /** What holds writes paused, or null. */
  write_pause_reason: 'update' | 'move' | null;
  /** Until when a lost connection still counts as updating. */
  deadline_at: string | null;
  card: UpdateCardView;
}
