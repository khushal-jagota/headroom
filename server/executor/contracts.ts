import type { WorkspaceState } from '../ticket_workspaces/contracts.ts';
import type { ExecutorIdentity } from '../execution_identity.ts';
import type { ChangeSignal } from '../core/changes/index.ts';
import type { FileHandle } from 'node:fs/promises';
import type { Principal } from '../core/contracts.ts';
import type { WireRootName, WireTypes } from './wire.generated.ts';
export interface WorkspaceStates extends Omit<WireTypes['WorkspaceStatesReply'], 'states'> {
  states: WorkspaceState[];
}
export interface ExecutorRefusal extends Omit<
  WireTypes['ExecutorRefusal'],
  'server_identity' | 'peer_identity'
> {
  server_identity: ExecutorIdentity;
  peer_identity: ExecutorIdentity | null;
}
export interface PresenceRecord {
  executor_incarnation: string | null;
  identity: ExecutorIdentity | null;
  last_contact_at_ms: number | null;
  last_lease_at_ms: number | null;
  continuous_since_ms: number | null;
  going_to_sleep_at_ms: number | null;
  lease: WireTypes['LeaseRequest'] | null;
  refusal: ExecutorRefusal | null;
}
export interface PresenceJudgement {
  presence: 'never' | 'refused' | 'asleep' | 'present' | 'not_heard_from';
  since_ms: number | null;
}

export interface AcceptedLease {
  previous: PresenceRecord | null;
  current: PresenceRecord;
  new_incarnation: boolean;
  replaced_incarnation: string | null;
}
export interface ExecutorHealthRead extends Omit<
  WireTypes['ExecutorHealthRead'],
  'identity' | 'refusal' | 'last_contact_at_ms'
> {
  identity: ExecutorIdentity | null;
  refusal: ExecutorRefusal | null;
  last_contact_at_ms: number | null;
}
export type StallLease = WireTypes['LeaseRequest'];
export type StallPresenceRecord = PresenceRecord;
export type UpdateCheck = () => WireTypes['MacUpdateCheck'] | Promise<WireTypes['MacUpdateCheck']>;
export type IncarnationReplaced = (replaced: string, current: string) => Promise<void>;
export interface MachinePresenceOptions {
  changes: ChangeSignal;
  machine_id?: string;
  application_revision?: string;
  clock?: () => number;
}

/** Caller-owned directory descriptors. Paths are diagnostic only. */
export type DirectoryHandle = Pick<FileHandle, 'fd' | 'close' | 'sync'>;
export interface HeldFileLocation {
  readonly parent: DirectoryHandle;
  readonly leaf: string;
  readonly path: string;
}
export interface FileOperationOptions {
  readonly signal?: AbortSignal;
}
/** A regular file held from digest through the final positional read. */
export interface InputFileReader {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}
export interface InputFile {
  readonly path: string;
  readonly sha256: string;
  readonly byte_count: number;
  readonly chunks: AsyncIterable<Uint8Array>;
  close(): Promise<void>;
}
/** An owned upload stream: destruction cancels its outstanding iterator read. */
export interface UploadSource extends AsyncIterable<Uint8Array> {
  destroy(error?: Error): void;
}
export interface HomeFileInbox {
  readonly upload_staging_root: string;
  authorize_upload(upload: WireTypes['FileUploadRequest']): void | Promise<void>;
  /** The served path of one Ticket file, after the shared path and private-name checks. */
  ticket_file_target(manifest: WireTypes['FileManifest']): Promise<string>;
  store_upload(
    upload: WireTypes['FileUploadRequest'],
    source: HeldFileLocation,
    options?: FileOperationOptions,
  ): Promise<void>;
  readonly runs: {
    authority(child: WireTypes['ChildReference']): Principal | Promise<Principal>;
  };
}
export interface HomeFilesOptions {
  readonly signal: AbortSignal;
}

/** Runtime values share the native executor wire types. */
export type WireValue<K extends WireRootName> = WireTypes[K];
export type MailboxCounter = number;
export const MailboxCommandState = {
  waiting: 'waiting',
  delivered: 'delivered',
  finished: 'finished',
  withdrawn: 'withdrawn',
  expired: 'expired',
} as const;
export type MailboxCommandState = (typeof MailboxCommandState)[keyof typeof MailboxCommandState];
export const CommandSettlementReason = {
  executor_process_replaced: 'executor_process_replaced',
  executor_process_restarted: 'executor_process_restarted',
  steer_turn_not_running: 'steer_turn_not_running',
  cancel_turn_no_longer_active: 'cancel_turn_no_longer_active',
  steer_delivery_limit_passed: 'steer_delivery_limit_passed',
  answered_request_not_open: 'answered_request_not_open',
  model_list_limit_passed: 'model_list_limit_passed',
  delivery_withdrawn: 'delivery_withdrawn',
} as const;
export type CommandSettlementReason =
  (typeof CommandSettlementReason)[keyof typeof CommandSettlementReason];
export interface MailboxRow {
  command: WireValue<'MailboxCommand'>;
  executor_incarnation: string;
  state: MailboxCommandState;
  result: WireValue<'CommandResult'> | null;
}
export type MailboxSettlement = readonly [WireValue<'MailboxCommand'>, WireValue<'CommandResult'>];
export type MailboxSettlements = readonly MailboxSettlement[];
export type MailboxSettledListener = (
  command: WireValue<'MailboxCommand'>,
  result: WireValue<'CommandResult'>,
) => void | Promise<void>;
export interface MailboxFetchResult {
  reply: WireValue<'MailboxPollReply'> | null;
  settled: MailboxSettlements;
  withdrawn_turns?: readonly WireValue<'TurnToken'>[];
  high_sequence?: number;
}
export interface MailboxRecordResult {
  reply: WireValue<'CommandOutcomeReply'>;
  settled: MailboxSettlements;
}

/** A rewritten prompt's exact turn and the two committed-delivery facts. */
export type PromptWrittenAgain = readonly [
  WireValue<'ChildReference'>,
  MailboxCounter,
  WireValue<'WritePrompt'>,
  boolean,
  boolean,
];
/** A prior uncertain record's exact sequence, command, and eventual delivery proof. */
export type LateSteerAfterRestart = readonly [string, MailboxCounter, string, boolean | null];
