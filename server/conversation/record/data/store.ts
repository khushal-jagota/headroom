import { sender_event } from './sender.ts';
import {
  record_cancellation,
  finish_cancellation,
  type CancellationOrigin,
} from '../../cancellations.ts';
import { settle_recipient_event } from '../../../message_delivery/data/recipient_deliveries.ts';
import { apply } from '../../../tickets/core/apply.ts';
import { settle_held_prompt } from '../held_prompts.ts';
import { clear_owner_send_payload } from '../owner_send_receipts.ts';
import { LAUNCH_TOKEN_ENVIRONMENT_NAME } from '../../../agent_identity/contracts.ts';
import { HOME_MACHINE_ID } from '../../../execution_identity.ts';
import { conversation_machine_id } from '../../../machines/conversation_machine.ts';
import { write_bindings } from '../../start_admission/index.ts';
import type { AdmissionDatabase, StartRequest } from '../../start_admission/contracts.ts';
import type {
  LocalChildCustodyRow,
  RecordedSourceSettlement,
} from '../../local_child_custody_contracts.ts';
import type { TurnToken } from '../../backends/contracts.ts';
import { AUTOMATIC_COMPACTION_MINIMUM_INPUT_TOKENS } from '../../runtime/configuration.ts';
import { read_unresolved_turns } from '../../deploy_interruptions/capture.ts';
import * as custody from './child_custody.ts';
import { SUPERVISED_CHILD_GENERATION_PREFIX } from '../../child_custody.ts';
import { read_ticket } from '../../../tickets/data/index.ts';
import {
  conversation_holds_an_unanswered_memory_loss,
  new_memory_notice_message_id,
} from '../../../runtime/worker_memory.ts';
import { worker_step_memory_loss_prompt } from '../../../runtime/logic/worker_step_prompt.ts';
/** Durable record primitives. Event append is completed with its projection in PR2. */
import { randomUUID } from 'node:crypto';
import { capture_savepoint_rollback } from '../../../core/database/index.ts';
import type {
  Database,
  ReadSql,
  SqlValue,
  TransactionSql,
  WriteOptions,
} from '../../../core/database/contracts.ts';
import {
  ComposerCatalogEntry,
  ConversationAlreadyStarted,
  PromptDeliveryStarted,
  PromptDispatchDecision,
} from '../../contracts.ts';
import type {
  ResolvedConversationStart,
  NativeMessageOperation,
  NativeMessageAdmission,
  DeploymentRecoveryReference,
} from '../../contracts.ts';
import {
  conversation_event_payload_from_canonical_json,
  conversation_event_payload_to_canonical_json,
} from '../codec.ts';
import { ConversationRecord, ConversationRecordMissing } from '../contracts.ts';
import type {
  ConversationRecordValues,
  SessionUpdate,
  StoredConversationEvent,
  ConversationStoreOptions,
  AppendOptions,
  EventMutation,
  EventTransactionResult,
  PreparedAttention,
  DeliveredPromptOptions,
  OpenRunTurn,
  ConversationRecordStore,
  AcceptedRecordEvent,
  RecordCommitParticipant,
  ConversationAttentionFacts,
  WorkerStepMemoryNote,
  PromptAdmission,
  DeliveryEvidence,
} from '../contracts.ts';
import {
  LIFECYCLE_CONTRACT_VERSION,
  LifecycleKind as K,
  LifecycleOperation as O,
  LifecycleStatus as S,
  recovery_refusal,
} from '../lifecycle.ts';
import type { ConversationTransactionParticipant, LifecycleFact } from '../lifecycle.ts';
import { apply_facts, participate, read_facts } from './lifecycle.ts';
import { RecordSettlement } from '../settlement.ts';
import type { RecordingSettlementOptions } from '../settlement.ts';
import { facts_after_restart } from '../../logic/retained_turn.ts';
import { VIEW_PROJECTION_VERSION } from '../../views/contracts.ts';
import { append_projection } from '../../views/data/writer.ts';
import {
  conversation_event_kinds_need_the_change_signal,
  PromptDiscardedEventPayload,
} from '../../events.ts';
import type { ConversationEventPayload } from '../../events.ts';

interface ConversationRow extends Omit<
  ConversationRecordValues,
  'identity_environment_variables' | 'composer_catalog'
> {
  identity_environment_variables: string;
  composer_catalog: string;
}
interface EventRow extends Omit<StoredConversationEvent, 'payload'> {
  payload: string;
}
const EVENT_COLUMNS = 'conversation_id,sequence,kind,payload,created_at';
function record(row: ConversationRow): ConversationRecord {
  return new ConversationRecord({
    ...row,
    identity_environment_variables: JSON.parse(row.identity_environment_variables) as [
      string,
      string,
    ][],
    composer_catalog: (
      JSON.parse(row.composer_catalog) as ConstructorParameters<typeof ComposerCatalogEntry>[0][]
    ).map((entry) => new ComposerCatalogEntry(entry)),
  });
}
function stored_event(row: EventRow): StoredConversationEvent {
  return { ...row, payload: conversation_event_payload_from_canonical_json(row.kind, row.payload) };
}
function record_from_start(
  start: ResolvedConversationStart,
  created_at: number,
): ConversationRecord {
  return new ConversationRecord({
    conversation_id: start.conversation_id,
    backend_key: start.backend_key,
    model: start.model,
    reasoning_effort: start.reasoning_effort,
    workspace_folder: start.workspace_folder,
    workspace_path_policy: start.workspace_path_policy,
    role_text: start.role_materials?.role_text ?? null,
    identity_environment_variables: start.role_materials?.identity_environment_variables ?? [],
    access: start.access,
    vendor_session_cursor: null,
    composer_catalog: [],
    latest_sequence: 0,
    latest_agent_activity_at: null,
    latest_agent_activity_sequence: 0,
    automatically_compacted_through_sequence: 0,
    working_turn_compacted_through_sequence: 0,
    automatic_compaction_attempted_through_sequence: 0,
    owner_read_through_sequence: 0,
    created_at,
  });
}
function composer_catalog_to_json(entries: readonly ComposerCatalogEntry[]): string {
  return JSON.stringify(
    entries.map((entry) => ({
      kind: entry.kind,
      display_text: entry.display_text,
      insertion_text: entry.insertion_text,
      description: entry.description,
      argument_hint: entry.argument_hint,
    })),
  );
}

function worker_step_ticket(
  sql: ReadSql,
  conversation_id: string,
  sender_message_id: string | null,
): string | null {
  return (
    sql.get<{ id: string }>(
      'SELECT t.id FROM ticket_step_attempts a JOIN tickets t ON t.id=a.ticket_id ' +
        'WHERE a.opener_message_id=? AND t.conversation_id=?',
      [sender_message_id, conversation_id],
    )?.id ?? null
  );
}

/** Common record reads and reservation primitives shared by the complete store. */
export class ConversationStorePrimitives {
  readonly blocked_local_conversations = new Set<string>();
  protected readonly database: Database;
  protected readonly integer_now: () => number;
  protected readonly transaction_participant: ConversationTransactionParticipant | null;
  constructor(
    database: Database,
    options: {
      integer_now?: () => number;
      transaction_participant?: ConversationTransactionParticipant | null;
    } = {},
  ) {
    this.database = database;
    this.integer_now = options.integer_now ?? (() => Math.floor(Date.now() / 1000));
    this.transaction_participant = options.transaction_participant ?? null;
  }
  create_conversation(
    start: ResolvedConversationStart,
    machine_id: string = HOME_MACHINE_ID,
  ): ConversationRecord {
    const value = record_from_start(start, this.integer_now());
    try {
      this.database.write((tx) => {
        tx.run(
          'INSERT INTO conversations (conversation_id,backend_key,model,reasoning_effort,workspace_folder,' +
            'workspace_path_policy,role_text,identity_environment_variables,access,vendor_session_cursor,' +
            'composer_catalog,latest_sequence,latest_agent_activity_at,latest_agent_activity_sequence,' +
            'automatically_compacted_through_sequence,automatic_compaction_attempted_through_sequence,' +
            'owner_read_through_sequence,created_at,machine_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          [
            value.conversation_id,
            value.backend_key,
            value.model,
            value.reasoning_effort,
            value.workspace_folder,
            value.workspace_path_policy,
            value.role_text,
            identity_environment_json(value.identity_environment_variables),
            value.access,
            value.vendor_session_cursor,
            composer_catalog_to_json(value.composer_catalog),
            value.latest_sequence,
            value.latest_agent_activity_at,
            value.latest_agent_activity_sequence,
            value.automatically_compacted_through_sequence,
            value.automatic_compaction_attempted_through_sequence,
            value.owner_read_through_sequence,
            value.created_at,
            machine_id,
          ],
        );
      });
    } catch (error) {
      if (
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        typeof error.code === 'string' &&
        error.code.startsWith('SQLITE_CONSTRAINT')
      ) {
        throw new ConversationAlreadyStarted(value.conversation_id, { cause: error });
      }
      throw error;
    }
    return value;
  }
  read_conversation(conversation_id: string): ConversationRecord | null {
    return this.database.read((sql) => {
      const row = sql.get<ConversationRow>('SELECT * FROM conversations WHERE conversation_id=?', [
        conversation_id,
      ]);
      return row === undefined ? null : record(row);
    });
  }
  read_conversation_records(conversation_ids: readonly string[]): readonly ConversationRecord[] {
    const ids = [...new Set(conversation_ids)];
    if (!ids.length) {
      return [];
    }
    return this.database.read((sql) =>
      sql
        .all<ConversationRow>(
          `SELECT * FROM conversations WHERE conversation_id IN (${ids.map(() => '?').join(',')}) ORDER BY conversation_id`,
          ids,
        )
        .map(record),
    );
  }
  get start_admission_database(): AdmissionDatabase {
    return this.database;
  }
  automatic_start_request(identity: string, conversation_id: string): StartRequest {
    return this.database.read((sql) => ({
      identity,
      work_class:
        sql.get('SELECT 1 FROM tickets WHERE conversation_id=?', [conversation_id]) === undefined
          ? 'supervisor'
          : 'worker',
      destination: conversation_machine_id(sql, conversation_id) ?? HOME_MACHINE_ID,
    }));
  }
  reserve_turn_number_in_transaction(tx: TransactionSql, conversation_id: string): number {
    const facts = tx.get<{ maximum: number }>(
      'SELECT COALESCE(MAX(turn_number),0) AS maximum FROM conversation_lifecycle_facts WHERE conversation_id=?',
      [conversation_id],
    )!;
    const occurrence = tx.get<{ maximum: number }>(
      'SELECT COALESCE(MAX(turn_number),0) AS maximum FROM conversation_turn_occurrences WHERE conversation_id=?',
      [conversation_id],
    )!;
    const number = Math.max(facts.maximum, occurrence.maximum) + 1;
    const epoch = tx.get<{ epoch: string }>(
      'SELECT epoch FROM conversation_runtime_epoch WHERE singleton=1',
    );
    if (epoch === undefined) throw new Error('conversation runtime epoch is absent');
    tx.run('INSERT INTO conversation_turn_occurrences VALUES (?,?,?,?)', [
      conversation_id,
      number,
      randomUUID().replaceAll('-', ''),
      epoch.epoch,
    ]);
    return number;
  }
  reserve_turn(conversation_id: string, requests: readonly StartRequest[] = []): number {
    return this.database.write(
      (tx) => {
        const number = this.reserve_turn_number_in_transaction(tx, conversation_id);
        write_bindings(tx, { conversation_id, turn_number: number }, requests);
        apply_facts(tx, conversation_id, [
          {
            kind: K.turn,
            identity: String(number),
            turn_number: number,
            operation: O.turn,
            status: S.intent,
            provider_identity: null,
          },
          {
            kind: K.attempt,
            identity: `prompt:${number}`,
            turn_number: number,
            operation: O.prompt,
            status: S.intent,
            provider_identity: null,
          },
        ]);
        participate(tx, this.transaction_participant, {
          conversation_id,
          facts: read_facts(tx, conversation_id),
          receipt_sequences: [],
          contract_version: LIFECYCLE_CONTRACT_VERSION,
        });
        return number;
      },
      { changeSignal: 'silent' },
    );
  }
  lifecycle_facts(conversation_id: string): readonly LifecycleFact[] {
    return this.database.read((sql) => read_facts(sql, conversation_id));
  }
  read_events_after(
    conversation_id: string,
    after_sequence: number,
  ): readonly StoredConversationEvent[] {
    return this.database.read((sql) =>
      sql
        .all<EventRow>(
          `SELECT ${EVENT_COLUMNS} FROM conversation_events ` +
            'WHERE conversation_id=? AND sequence>? ORDER BY sequence',
          [conversation_id, after_sequence],
        )
        .map(stored_event),
    );
  }
  read_latest_events(
    conversation_id: string,
    options: { before_sequence: number | null; limit: number },
  ): readonly StoredConversationEvent[] {
    const parameters: SqlValue[] = [conversation_id];
    const before = options.before_sequence === null ? '' : ' AND sequence<?';
    if (options.before_sequence !== null) {
      parameters.push(options.before_sequence);
    }
    parameters.push(options.limit);
    return this.database.read((sql) =>
      sql
        .all<EventRow>(
          `SELECT * FROM (SELECT ${EVENT_COLUMNS} FROM conversation_events ` +
            `WHERE conversation_id=?${before} ORDER BY sequence DESC LIMIT ?) ORDER BY sequence`,
          parameters,
        )
        .map(stored_event),
    );
  }
  read_event(conversation_id: string, sequence: number): StoredConversationEvent | null {
    return this.database.read((sql) => {
      const row = sql.get<EventRow>(
        `SELECT ${EVENT_COLUMNS} FROM conversation_events WHERE conversation_id=? AND sequence=?`,
        [conversation_id, sequence],
      );
      return row === undefined ? null : stored_event(row);
    });
  }
  /** An accepted non-steer prompt starts the current turn; a steer continues it. */
  current_turn_start_sequence(conversation_id: string): number | null {
    return this.database.read(
      (sql) =>
        sql.get<{ sequence: number }>(
          "SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='prompt' " +
            "AND json_extract(payload,'$.mode')<>'steer' ORDER BY sequence DESC LIMIT 1",
          [conversation_id],
        )?.sequence ?? null,
    );
  }
  sender_message_outcome(
    conversation_id: string,
    sender_message_id: string,
  ): StoredConversationEvent | null {
    return this.database.read((sql) => {
      const row = sender_event(sql, conversation_id, sender_message_id, 'DESC');
      return row === undefined ? null : stored_event(row);
    });
  }
  /** The saved answer row that carries this operation ID, if any. */
  answer_operation_outcome(
    conversation_id: string,
    operation_id: string,
  ): StoredConversationEvent | null {
    return this.database.read((sql) => {
      const row = sql.get<EventRow>(
        `SELECT ${EVENT_COLUMNS} FROM conversation_events ` +
          "WHERE conversation_id=? AND json_extract(payload,'$.operation_id')=? " +
          "AND kind IN ('permission_answered','user_input_answered') ORDER BY sequence DESC LIMIT 1",
        [conversation_id, operation_id],
      );
      return row === undefined ? null : stored_event(row);
    });
  }
  /** Conversations with a permission ask that waits for an answer. */
  conversations_with_waiting_permission_asks(): readonly string[] {
    return this.database.read((sql) =>
      sql
        .all<{ conversation_id: string }>(
          'SELECT DISTINCT conversation_id FROM conversation_lifecycle_facts ' +
            "WHERE kind='request' AND operation='permission' AND status='pending' " +
            'ORDER BY conversation_id',
        )
        .map((row) => row.conversation_id),
    );
  }
  /** The recorded permission ask with this Panels ask ID, if any. */
  permission_ask(conversation_id: string, ask_id: string): StoredConversationEvent | null {
    return this.database.read((sql) => {
      const row = sql.get<EventRow>(
        `SELECT ${EVENT_COLUMNS} FROM conversation_events ` +
          "WHERE conversation_id=? AND kind='permission_asked' " +
          "AND json_extract(payload,'$.ask_id')=? ORDER BY sequence DESC LIMIT 1",
        [conversation_id, ask_id],
      );
      return row === undefined ? null : stored_event(row);
    });
  }
  /** Whether Dangerous mode already gave this ask back to people. */
  dangerous_mode_released(conversation_id: string, ask_id: string): boolean {
    return this.database.read(
      (sql) =>
        sql.get(
          'SELECT 1 FROM conversation_events ' +
            "WHERE conversation_id=? AND kind='dangerous_mode_released' " +
            "AND json_extract(payload,'$.ask_id')=? LIMIT 1",
          [conversation_id, ask_id],
        ) !== undefined,
    );
  }
  latest_turn_ended_sequences(conversation_ids: readonly string[]): ReadonlyMap<string, number> {
    const ids = [...new Set(conversation_ids)];
    if (!ids.length) {
      return new Map();
    }
    return this.database.read(
      (sql) =>
        new Map(
          sql
            .all<{ conversation_id: string; latest: number }>(
              'SELECT conversation_id,MAX(sequence) AS latest FROM conversation_events ' +
                `WHERE kind='turn_ended' AND conversation_id IN (${ids.map(() => '?').join(',')}) GROUP BY conversation_id ORDER BY conversation_id`,
              ids,
            )
            .map((row) => [row.conversation_id, row.latest]),
        ),
    );
  }
  owner_read_through_sequences(conversation_ids: readonly string[]): ReadonlyMap<string, number> {
    const ids = [...new Set(conversation_ids)];
    if (!ids.length) {
      return new Map();
    }
    return this.database.read(
      (sql) =>
        new Map(
          sql
            .all<{ conversation_id: string; owner_read_through_sequence: number }>(
              'SELECT conversation_id,owner_read_through_sequence FROM conversations ' +
                `WHERE conversation_id IN (${ids.map(() => '?').join(',')}) ORDER BY conversation_id`,
              ids,
            )
            .map((row) => [row.conversation_id, row.owner_read_through_sequence]),
        ),
    );
  }
  has_delivered_prompt(conversation_id: string): boolean {
    return this.database.read(
      (sql) =>
        sql.get(
          'SELECT 1 FROM conversation_events INDEXED BY sqlite_autoindex_conversation_events_1 ' +
            "WHERE conversation_id=? AND kind='prompt' LIMIT 1",
          [conversation_id],
        ) !== undefined,
    );
  }
  update_session_in_transaction(
    tx: TransactionSql,
    conversation_id: string,
    update: SessionUpdate,
  ): void {
    if (update.vendor_session_cursor != null) {
      tx.run('UPDATE conversations SET vendor_session_cursor=? WHERE conversation_id=?', [
        update.vendor_session_cursor,
        conversation_id,
      ]);
    }
    if (update.composer_catalog != null) {
      tx.run('UPDATE conversations SET composer_catalog=? WHERE conversation_id=?', [
        composer_catalog_to_json(update.composer_catalog),
        conversation_id,
      ]);
    }
  }
}

interface WriteResult<T> {
  readonly value: T;
  readonly payloads: readonly ConversationEventPayload[];
  readonly always_announce?: boolean;
}
interface InsertOptions {
  readonly lifecycle?: readonly LifecycleFact[];
  readonly recording_receipt?: NativeMessageOperation | null;
  readonly extra_recording_receipts?: readonly NativeMessageOperation[];
  readonly native_message_admission?: NativeMessageAdmission | null;
}
function synchronously<T>(operation: () => T): T {
  const result = operation();
  if (
    result !== null &&
    (typeof result === 'object' || typeof result === 'function') &&
    typeof (result as { then?: unknown }).then === 'function'
  ) {
    if (result instanceof Promise) {
      void result.catch(() => {});
    }
    throw new TypeError('conversation transaction participants must be synchronous');
  }
  return result;
}

/** The record owns every append. The core publishes returned rows after this call commits.
 * Each synchronous method attempts one transaction. The async core uses settle_recording
 * around complete writes for Python's contention and retained-save retry behavior.
 */
export class ConversationStore
  extends ConversationStorePrimitives
  implements ConversationRecordStore
{
  readonly #participants: ConversationStoreOptions;
  readonly #settlement = new RecordSettlement();

  constructor(database: Database, options: ConversationStoreOptions = {}) {
    super(database, options);
    this.#participants = options;
  }

  settle_recording<T>(
    conversation_id: string,
    operation: () => T | Promise<T>,
    options: RecordingSettlementOptions = {},
  ): Promise<T> {
    return this.#settlement.settle_recording(conversation_id, operation, options);
  }

  finish_writes(): Promise<void> {
    return this.#settlement.finish_writes();
  }

  get database_unusable_error(): unknown {
    return this.#settlement.database_unusable_error;
  }

  readonly #startup_source_proofs = new Map<
    string,
    { row: LocalChildCustodyRow; ticket_worker: boolean }
  >();
  readonly #settled_recorded_turns = new Map<string, TurnToken>();
  #reconciliation_prepared = false;

  async has_recorded_source(conversation_id: string): Promise<boolean> {
    return this.database.read((sql) => custody.read(sql, conversation_id) !== undefined);
  }
  async recorded_source_retirement_proven(conversation_id: string): Promise<boolean> {
    return this.database.read((sql) => {
      const row = custody.read(sql, conversation_id);
      const proof = this.#startup_source_proofs.get(conversation_id);
      return (
        row !== undefined &&
        (row.state === 'retired' ||
          (proof !== undefined &&
            custody.same(row, proof.row) &&
            custody.is_ticket_conversation(sql, conversation_id) === proof.ticket_worker))
      );
    });
  }
  async recorded_source_block_reason(conversation_id: string): Promise<string> {
    // A marked pending row without a record never spawned, so no reboot is needed for it.
    const needs_reboot = this.database.read((sql) => {
      const row = custody.read(sql, conversation_id);
      return (
        row?.state === 'launch_pending' &&
        row.supervision_record === null &&
        !row.generation.startsWith(SUPERVISED_CHILD_GENERATION_PREFIX)
      );
    });
    return needs_reboot
      ? "The home stopped before it saved the agent's process identity. Your conversation is safe: a second agent cannot start. Reboot this same host, reopen Panels, select Stop, then send your message again. A restart of Panels alone does not clear this block."
      : 'The home stopped during agent startup. A second agent cannot start. Select Stop to end the previous agent before another can start. If Stop fails, the previous process still needs cleanup.';
  }
  settled_recorded_turn(conversation_id: string): TurnToken | null {
    return this.#settled_recorded_turns.get(conversation_id) ?? null;
  }
  async retire_idle_recorded_source(
    conversation_id: string,
    options: { inspect_only?: boolean; deadline?: number } = {},
  ): Promise<boolean> {
    return this.#settlement.retain_recording(
      (async () => {
        const { source, ticket_worker } = this.database.read((sql) => ({
          source: custody.read(sql, conversation_id),
          ticket_worker: custody.is_ticket_conversation(sql, conversation_id),
        }));
        const stop = options.deadline === undefined ? undefined : { deadline: options.deadline };
        const inspector = this.#participants.local_child_custody;
        if (source === undefined) return false;
        let proven =
          source.state === 'retired' ||
          (await inspector?.retirement_row_proven(source, stop, ticket_worker)) === true;
        const identity = custody.identity(source);
        if (!proven && !options.inspect_only && source.state === 'started' && identity !== null)
          proven =
            (await inspector?.stop_recorded_child(identity, source.host, stop, ticket_worker)) ===
            true;
        if (!proven) return false;
        return this.#settlement.write_recording(() =>
          this.#write_custody((tx) => {
            if (
              !custody.same(custody.read(tx, conversation_id), source) ||
              custody.is_ticket_conversation(tx, conversation_id) !== ticket_worker ||
              tx.get(
                "SELECT 1 FROM conversation_lifecycle_facts WHERE conversation_id=? AND ((kind='turn' AND status IN ('intent','running','unknown')) OR (kind='attempt' AND status IN ('intent','unknown')) OR (kind='request' AND status IN ('pending','answering'))) LIMIT 1",
                [conversation_id],
              ) !== undefined
            )
              return false;
            custody.write_retired(tx, conversation_id, source.generation);
            return true;
          }),
        );
      })(),
    );
  }
  async #stop_recorded_turn(
    source: LocalChildCustodyRow,
    origin: CancellationOrigin | undefined,
    stop: () => Promise<boolean | undefined> | undefined,
  ): Promise<boolean | undefined> {
    if (!origin) return stop();
    const conversation_id = source.conversation_id;
    const turn = this.database.read((sql) =>
      sql.get<{ turn_number: number }>(
        'SELECT turn_number FROM conversation_turn_occurrences WHERE conversation_id=? AND occurrence_id=? AND runtime_epoch=?',
        [conversation_id, source.occurrence_id, source.runtime_epoch],
      ),
    );
    if (!turn) return stop();
    const cancellation = await this.#settlement.write_recording(() =>
      record_cancellation(
        this.database,
        { conversation_id, turn_number: turn.turn_number },
        { child_id: source.generation },
        'stop',
        origin,
        this.integer_now() * 1000,
      ),
    );
    const proven = await stop();
    await this.#settlement.write_recording(() =>
      finish_cancellation(
        this.database,
        cancellation,
        proven ? 'succeeded' : 'uncertain',
        this.integer_now() * 1000,
      ),
    );
    return proven;
  }

  async settle_recorded_source(
    conversation_id: string,
    options: { inspect_only?: boolean; deadline?: number; origin?: CancellationOrigin } = {},
  ): Promise<RecordedSourceSettlement | null> {
    return this.#settlement.retain_recording(
      (async () => {
        const { source, ticket_worker } = this.database.read((sql) => ({
          source: custody.read(sql, conversation_id),
          ticket_worker: custody.is_ticket_conversation(sql, conversation_id),
        }));
        const stop = options.deadline === undefined ? undefined : { deadline: options.deadline };
        if (source === undefined) return null;
        const inspector = this.#participants.local_child_custody;
        if (!inspector && source.state !== 'retired') return null;
        let result: RecordedSourceSettlement;
        if (source.state === 'launch_pending') {
          const proven =
            source.supervision_record !== null
              ? options.inspect_only
                ? await inspector?.inspect_supervision(source.supervision_record, undefined, stop)
                : await this.#stop_recorded_turn(source, options.origin, () =>
                    inspector?.stop_supervision(source.supervision_record!, undefined, stop),
                  )
              : await inspector?.retirement_row_proven(source, stop, ticket_worker);
          if (proven !== true) return null;
          result = 'undelivered';
        } else if (source.state === 'retired') result = 'retired';
        else {
          const identity = custody.identity(source);
          if (identity === null) return null;
          const proven = options.inspect_only
            ? await inspector?.retirement_row_proven(source, stop, ticket_worker)
            : await this.#stop_recorded_turn(source, options.origin, () =>
                inspector?.stop_recorded_child(identity, source.host, stop, ticket_worker),
              );
          if (proven !== true) return null;
          result = 'retired';
        }
        const token = await this.#settlement.write_recording(() =>
          this.#write_custody((tx) => {
            if (
              !custody.same(custody.read(tx, conversation_id), source) ||
              custody.is_ticket_conversation(tx, conversation_id) !== ticket_worker
            )
              return null;
            const occurrence = tx.get<{ turn_number: number }>(
              'SELECT turn_number FROM conversation_turn_occurrences WHERE conversation_id=? AND occurrence_id=? AND runtime_epoch=?',
              [conversation_id, source.occurrence_id, source.runtime_epoch],
            );
            if (occurrence === undefined) return null;
            const number = occurrence.turn_number;
            const facts = read_facts(tx, conversation_id);
            let settled: readonly LifecycleFact[];
            if (result === 'undelivered') {
              const turn = facts.find((f) => f.kind === K.turn && f.turn_number === number);
              const prompt = facts.find(
                (f) => f.kind === K.attempt && f.identity === `prompt:${number}`,
              );
              if (
                turn === undefined ||
                prompt === undefined ||
                (turn.status !== S.intent && turn.status !== S.unavailable) ||
                (prompt.status !== S.intent && prompt.status !== S.suppressed)
              )
                return null;
              settled = [
                { ...turn, status: S.unavailable },
                { ...prompt, status: S.suppressed },
              ];
            } else {
              custody.write_retired(tx, conversation_id, source.generation);
              settled = facts_after_restart(facts, null);
            }
            apply_facts(tx, conversation_id, [
              ...settled,
              {
                kind: K.attempt,
                identity: `cancel:recorded:${number}:${source.generation}`,
                turn_number: number,
                operation: O.cancel,
                status: S.accepted,
                provider_identity: null,
              },
            ]);
            this.#participate(tx, conversation_id, []);
            tx.run(
              'DELETE FROM automatic_start_bindings WHERE conversation_id=? AND turn_number=?',
              [conversation_id, number],
            );
            return { conversation_id, turn_number: number };
          }),
        );
        if (token === null) return null;
        this.#settled_recorded_turns.set(conversation_id, token);
        this.blocked_local_conversations.delete(conversation_id);
        return result;
      })(),
    );
  }
  async prepare_reconciliation(open_runs: ReadonlyMap<string, OpenRunTurn>): Promise<void> {
    return this.#settlement.retain_recording(
      (async () => {
        this.#startup_source_proofs.clear();
        // One-release upgrade cleanup only. Delete this path after every home runs one
        // start of this release. New conversations never create physical custody rows.
        const legacy = this.database.read((sql) =>
          sql
            .all<LocalChildCustodyRow>(
              "SELECT * FROM conversation_child_custody WHERE state!='retired'",
            )
            .map((row) => ({
              row,
              ticket_worker: custody.is_ticket_conversation(sql, row.conversation_id),
            })),
        );
        const inspector = this.#participants.local_child_custody;
        const origin: CancellationOrigin = {
          reason: 'home_startup_cleanup',
          subsystem: 'home_lifecycle',
        };
        for (const { row, ticket_worker } of legacy) {
          let proven =
            (await inspector?.retirement_row_proven(row, undefined, ticket_worker)) === true;
          if (
            !proven &&
            inspector &&
            row.state === 'launch_pending' &&
            row.supervision_record !== null
          )
            proven =
              (await this.#stop_recorded_turn(row, origin, () =>
                inspector.stop_supervision(row.supervision_record!),
              )) === true;
          const identity = custody.identity(row);
          if (!proven && inspector && row.state === 'started' && identity !== null)
            proven =
              (await this.#stop_recorded_turn(row, origin, () =>
                inspector.stop_recorded_child(identity, row.host, undefined, ticket_worker),
              )) === true;
          if (proven)
            this.#write_custody((tx) => {
              if (custody.same(custody.read(tx, row.conversation_id), row))
                custody.write_retired(tx, row.conversation_id, row.generation);
            });
        }
        const candidates = this.database.read((sql) =>
          read_unresolved_turns(sql, { include_custody_unavailable: true }),
        );
        for (const turn of candidates) {
          if (open_runs.has(turn.conversation_id)) continue;
          const { source, ticket_worker } = this.database.read((sql) => ({
            source: custody.read(sql, turn.conversation_id),
            ticket_worker: custody.is_ticket_conversation(sql, turn.conversation_id),
          }));
          if (
            source !== undefined &&
            (source.state === 'retired' ||
              (await this.#participants.local_child_custody?.retirement_row_proven(
                source,
                undefined,
                ticket_worker,
              )) === true)
          )
            this.#startup_source_proofs.set(turn.conversation_id, { row: source, ticket_worker });
        }
        this.#reconciliation_prepared = true;
      })(),
    );
  }

  #write_custody<T>(operation: (tx: TransactionSql) => T): T {
    return this.database.write(operation, { changeSignal: 'silent' });
  }

  bind_interruption_delivery(
    conversation_id: string,
    turn_number: number,
    references: readonly DeploymentRecoveryReference[] | null = null,
    recovery_sender_message_ids: ReadonlyMap<string, string> | null = null,
    sender_message_ids: readonly (string | null)[] = [],
  ): void {
    this.#write((tx) => {
      const bind = this.#participants.bind_interruption_delivery;
      if (bind !== undefined)
        synchronously(() =>
          bind(
            tx,
            conversation_id,
            turn_number,
            references,
            recovery_sender_message_ids,
            sender_message_ids,
          ),
        );
      return { value: undefined, payloads: [] };
    });
  }

  #write<T>(operation: (tx: TransactionSql) => WriteResult<T>): T {
    const options: WriteOptions = { changeSignal: 'silent' };
    return this.database.write((tx) => {
      const result = operation(tx);
      if (
        result.always_announce ||
        conversation_event_kinds_need_the_change_signal(
          result.payloads.map((payload) => payload.kind),
        )
      ) {
        options.changeSignal = 'emit';
      }
      return result.value;
    }, options);
  }

  #require_record(
    tx: ReadSql,
    conversation_id: string,
  ): { latest_sequence: number; owner_read_through_sequence: number } {
    const row = tx.get<{ latest_sequence: number; owner_read_through_sequence: number }>(
      'SELECT latest_sequence,owner_read_through_sequence FROM conversations WHERE conversation_id=?',
      [conversation_id],
    );
    if (row === undefined) {
      throw new ConversationRecordMissing(conversation_id);
    }
    return row;
  }

  #prepare_attention(tx: TransactionSql, conversation_id: string): PreparedAttention | null {
    const prepare = this.#participants.prepare_attention;
    return prepare === undefined ? null : synchronously(() => prepare(tx, conversation_id));
  }

  #finish_attention(
    tx: TransactionSql,
    conversation_id: string,
    prepared: PreparedAttention | null,
    written: readonly StoredConversationEvent[],
    occurred_at: number,
  ): void {
    if (prepared !== null) {
      const current = this.#require_record(tx, conversation_id);
      synchronously(() =>
        prepared(tx, {
          written,
          owner_read_through_sequence: current.owner_read_through_sequence,
          occurred_at,
        }),
      );
    }
  }

  #participate(
    tx: TransactionSql,
    conversation_id: string,
    written: readonly StoredConversationEvent[],
  ): void {
    participate(tx, this.transaction_participant, {
      conversation_id,
      facts: read_facts(tx, conversation_id),
      receipt_sequences: written.map((event) => event.sequence),
      contract_version: LIFECYCLE_CONTRACT_VERSION,
    });
  }

  #settle_delivery(
    tx: TransactionSql,
    conversation_id: string,
    facts: readonly LifecycleFact[],
    options: DeliveryEvidence = {},
  ): void {
    const settle = this.#participants.settle_delivery;
    if (settle !== undefined) {
      synchronously(() =>
        settle(tx, conversation_id, {
          facts,
          now: this.integer_now(),
          ...options,
        }),
      );
    }
  }

  #insert_rows(
    tx: TransactionSql,
    conversation_id: string,
    payloads: readonly ConversationEventPayload[],
    options: InsertOptions = {},
  ): readonly StoredConversationEvent[] {
    const expand = this.#participants.event_participant;
    const all_payloads =
      expand === undefined
        ? payloads
        : [...payloads, ...synchronously(() => expand(tx, conversation_id, payloads))];
    const created_at = this.integer_now();
    const latest = this.#require_record(tx, conversation_id).latest_sequence;
    const lifecycle = options.lifecycle ?? [];
    // Release suppressed interruption reservations before a discarded opener can queue its retry.
    this.#settle_delivery(
      tx,
      conversation_id,
      lifecycle.filter((fact) => fact.status === S.suppressed),
    );
    const operations = [
      ...(options.recording_receipt == null ? [] : [options.recording_receipt]),
      ...(options.extra_recording_receipts ?? []),
    ];
    const written = all_payloads.map((payload, offset): StoredConversationEvent => {
      const sequence = latest + offset + 1;
      tx.run(
        'INSERT INTO conversation_events (conversation_id,sequence,kind,payload,created_at) VALUES (?,?,?,?,?)',
        [
          conversation_id,
          sequence,
          payload.kind,
          conversation_event_payload_to_canonical_json(payload),
          created_at,
        ],
      );
      clear_owner_send_payload(tx, conversation_id, payload);
      settle_held_prompt(tx, conversation_id, payload);
      settle_recipient_event(tx, conversation_id, payload);
      for (const operation of operations) {
        if (
          'sender_message_id' in payload &&
          payload.sender_message_id === operation.submission_id &&
          operation.in_commit != null
        ) {
          synchronously(() =>
            operation.in_commit!(
              tx,
              conversation_id,
              payload,
              options.native_message_admission ?? null,
            ),
          );
        }
      }
      return { conversation_id, sequence, kind: payload.kind, payload, created_at };
    });
    tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [
      latest + all_payloads.length,
      conversation_id,
    ]);
    apply_facts(tx, conversation_id, lifecycle);
    const refusal = payloads.find((payload) => payload.kind === 'prompt_delivery_refused');
    const uncertain = payloads.find((payload) => payload.kind === 'prompt_delivery_uncertain');
    this.#settle_delivery(
      tx,
      conversation_id,
      lifecycle.filter((fact) => fact.status === S.refused || fact.status === S.unknown),
      {
        failure_reason: refusal
          ? recovery_refusal(refusal.refusal_reason, refusal.refusal_detail)
          : uncertain?.failure_detail
            ? `Recovery delivery is uncertain. ${uncertain.failure_detail}`
            : null,
      },
    );
    // While an old view replays, its events stay canonical. The rebuilder appends the
    // tail under the same write lock before it installs the complete projection.
    if (
      latest === 0 ||
      tx.get(
        'SELECT 1 FROM conversation_view_state WHERE conversation_id=? AND projection_version=? AND through_sequence=?',
        [conversation_id, VIEW_PROJECTION_VERSION, latest],
      )
    )
      append_projection(tx, written);
    return written;
  }

  append_in_transaction(
    tx: TransactionSql,
    conversation_id: string,
    payloads: readonly ConversationEventPayload[],
    options: AppendOptions = {},
  ): readonly StoredConversationEvent[] {
    if (payloads.length === 0 && (options.lifecycle?.length ?? 0) === 0) {
      return [];
    }
    const prepared = this.#prepare_attention(tx, conversation_id);
    const written = this.#insert_rows(tx, conversation_id, payloads, options);
    if (written.length === 0) {
      this.#participate(tx, conversation_id, written);
      return written;
    }
    const last = written[written.length - 1];
    if (options.agent_activity) {
      tx.run(
        'UPDATE conversations SET latest_agent_activity_at=?,latest_agent_activity_sequence=? WHERE conversation_id=?',
        [last.created_at, last.sequence, conversation_id],
      );
    }
    if (options.automatic_compaction_confirmed) {
      tx.run(
        'UPDATE conversations SET automatic_compaction_attempted_through_sequence=latest_agent_activity_sequence WHERE conversation_id=?',
        [conversation_id],
      );
      const compaction = written.findLast((event) => event.kind === 'context_compacted');
      if (compaction !== undefined) {
        tx.run(
          'UPDATE conversations SET automatically_compacted_through_sequence=? WHERE conversation_id=?',
          [compaction.sequence, conversation_id],
        );
        if (options.working_turn_compaction_confirmed)
          tx.run(
            'UPDATE conversations SET working_turn_compacted_through_sequence=? WHERE conversation_id=?',
            [compaction.sequence, conversation_id],
          );
      }
    } else if (options.automatic_compaction_result === 'not_compacted') {
      tx.run(
        'UPDATE conversations SET automatic_compaction_attempted_through_sequence=latest_agent_activity_sequence ' +
          'WHERE conversation_id=?',
        [conversation_id],
      );
    }
    if (options.owner_read_through_sequence != null) {
      tx.run(
        'UPDATE conversations SET owner_read_through_sequence=MAX(owner_read_through_sequence,?) WHERE conversation_id=?',
        [options.owner_read_through_sequence, conversation_id],
      );
    }
    this.#finish_attention(tx, conversation_id, prepared, written, last.created_at);
    this.#participate(tx, conversation_id, written);
    return written;
  }

  append_events(
    conversation_id: string,
    payloads: readonly ConversationEventPayload[],
    options: AppendOptions = {},
  ): readonly StoredConversationEvent[] {
    return this.#write((tx) => ({
      value: this.append_in_transaction(tx, conversation_id, payloads, options),
      payloads,
    }));
  }

  append_event(
    conversation_id: string,
    payload: ConversationEventPayload,
    options: AppendOptions = {},
  ): StoredConversationEvent {
    return this.append_events(conversation_id, [payload], options)[0];
  }

  append_turn_ending(
    conversation_id: string,
    payloads: readonly ConversationEventPayload[],
    options: AppendOptions,
  ): readonly StoredConversationEvent[] {
    return this.append_events(conversation_id, payloads, options);
  }

  transact_events<T>(
    conversation_id: string,
    work: (tx: TransactionSql) => EventMutation<T>,
    options: AppendOptions = {},
  ): EventTransactionResult<T> {
    return this.#write((tx) => {
      this.#require_record(tx, conversation_id);
      const result = synchronously(() => work(tx));
      const written = this.append_in_transaction(tx, conversation_id, result.payloads, options);
      return {
        value: { value: result.value, written },
        payloads: written.map((row) => row.payload),
      };
    });
  }

  append_delivered_prompt(
    conversation_id: string,
    options: DeliveredPromptOptions,
  ): readonly StoredConversationEvent[] {
    const prompts = [options.prompt, ...(options.extra_prompts ?? [])];
    const payloads = options.model_change === null ? prompts : [options.model_change, ...prompts];
    return this.#write((tx) => {
      const prepared = this.#prepare_attention(tx, conversation_id);
      const written = this.#insert_rows(tx, conversation_id, payloads, {
        lifecycle: options.lifecycle,
        recording_receipt: options.recording_receipt,
        extra_recording_receipts: options.extra_recording_receipts,
        native_message_admission: { fate: new PromptDeliveryStarted() },
      });
      this.#settle_delivery(tx, conversation_id, options.lifecycle ?? [], {
        composed_content_delivered: options.composed_content_delivered ?? true,
        sender_message_ids: prompts.map((prompt) => prompt.sender_message_id),
      });
      if (options.model_change !== null) {
        tx.run('UPDATE conversations SET model=?,reasoning_effort=? WHERE conversation_id=?', [
          options.model_change.model,
          options.model_change.reasoning_effort,
          conversation_id,
        ]);
      }
      const owner_sequences = written
        .filter((row) => row.payload.kind === 'prompt' && row.payload.sender?.kind === 'owner')
        .map((row) => row.sequence);
      if (owner_sequences.length > 0) {
        const through = options.owner_read_through_sequence ?? Math.max(...owner_sequences);
        tx.run(
          'UPDATE conversations SET owner_read_through_sequence=MAX(owner_read_through_sequence,?) WHERE conversation_id=?',
          [through, conversation_id],
        );
      }
      this.#finish_attention(
        tx,
        conversation_id,
        prepared,
        written,
        written[written.length - 1].created_at,
      );
      this.#participate(tx, conversation_id, written);
      return { value: written, payloads };
    });
  }

  transition_lifecycle(
    conversation_id: string,
    facts: readonly LifecycleFact[],
    delivery?: DeliveryEvidence,
  ): void {
    this.#write((tx) => {
      apply_facts(tx, conversation_id, facts);
      this.#settle_delivery(tx, conversation_id, facts, delivery);
      this.#participate(tx, conversation_id, []);
      return { value: undefined, payloads: [], always_announce: delivery !== undefined };
    });
  }

  advance_owner_read_through_sequence(
    conversation_id: string,
    through_sequence: number,
  ): ConversationRecord | null {
    if (through_sequence < 0) {
      throw new Error('through_sequence must be non-negative');
    }
    return this.#write((tx) => {
      const prepared = this.#prepare_attention(tx, conversation_id);
      tx.run(
        'UPDATE conversations SET owner_read_through_sequence=MAX(owner_read_through_sequence,MIN(?,latest_sequence)) ' +
          'WHERE conversation_id=?',
        [through_sequence, conversation_id],
      );
      const row = tx.get<ConversationRow>('SELECT * FROM conversations WHERE conversation_id=?', [
        conversation_id,
      ]);
      if (row !== undefined) {
        this.#finish_attention(tx, conversation_id, prepared, [], this.integer_now());
      }
      return { value: row === undefined ? null : record(row), payloads: [], always_announce: true };
    });
  }

  open_turn_holds_only_memory_notices(conversation_id: string): boolean {
    return this.database.read((sql) => {
      const rows = sql.all<{ sender_message_id: string | null }>(
        "SELECT json_extract(payload,'$.sender_message_id') AS sender_message_id " +
          "FROM conversation_events WHERE conversation_id=? AND kind IN ('prompt','prompt_delivery_uncertain') " +
          'AND sequence>COALESCE((SELECT MAX(sequence) FROM conversation_events ' +
          "WHERE conversation_id=? AND kind='turn_ended'),0) ORDER BY sequence",
        [conversation_id, conversation_id],
      );
      return (
        rows.length > 0 &&
        rows.every((row) => this.#participants.is_memory_notice?.(row.sender_message_id) ?? false)
      );
    });
  }

  worker_step_memory_note(
    conversation_id: string,
    sender_message_ids: readonly string[],
  ): WorkerStepMemoryNote | null {
    return this.database.read((sql) => {
      if (
        (this.#participants.may_start_turn?.(sql, conversation_id, null, 'idle_compaction') ??
          null) !== null ||
        !conversation_holds_an_unanswered_memory_loss(sql, conversation_id)
      )
        return null;
      for (const sender_message_id of sender_message_ids) {
        const ticket_id = worker_step_ticket(sql, conversation_id, sender_message_id);
        if (ticket_id === null) continue;
        return {
          after_sender_message_id: sender_message_id,
          sender_message_id: new_memory_notice_message_id(),
          text: worker_step_memory_loss_prompt(read_ticket(sql, ticket_id)),
        };
      }
      return null;
    });
  }

  idle_compaction_refusal(conversation_id: string): string | null {
    return this.database.read(
      (sql) =>
        this.#participants.may_start_turn?.(sql, conversation_id, null, 'idle_compaction') ?? null,
    );
  }

  conversations_due_for_automatic_compaction(options: {
    due_at_or_before: number;
    activity_after: number;
    /** Ask about this conversation only. */
    conversation_id?: string;
  }): readonly string[] {
    return this.database.read((sql) =>
      sql
        .all<{ conversation_id: string }>(
          'SELECT conversation_id FROM conversations WHERE latest_agent_activity_at IS NOT NULL ' +
            'AND (? IS NULL OR conversation_id=?) ' +
            'AND latest_agent_activity_at<=? AND latest_agent_activity_at>? ' +
            'AND latest_agent_activity_sequence>automatic_compaction_attempted_through_sequence ' +
            "AND (SELECT json_extract(payload,'$.context_input_tokens') FROM conversation_events " +
            "WHERE conversation_id=conversations.conversation_id AND kind='token_usage' AND sequence > COALESCE((SELECT sequence FROM conversation_events WHERE conversation_id=conversations.conversation_id AND kind='turn_ended' ORDER BY sequence DESC LIMIT 1 OFFSET 1),0) ORDER BY sequence DESC LIMIT 1)>=? " +
            'ORDER BY latest_agent_activity_at,conversation_id',
          [
            options.conversation_id ?? null,
            options.conversation_id ?? null,
            options.due_at_or_before,
            options.activity_after,
            AUTOMATIC_COMPACTION_MINIMUM_INPUT_TOKENS,
          ],
        )
        .filter(
          (row) =>
            (this.#participants.may_start_turn?.(
              sql,
              row.conversation_id,
              null,
              'idle_compaction',
            ) ?? null) === null,
        )
        .map((row) => row.conversation_id),
    );
  }

  admit_sender_messages(
    conversation_id: string,
    messages: readonly PromptDiscardedEventPayload[],
    options: {
      lifecycle_if_all_suppressed?: readonly LifecycleFact[];
      automatic_compaction?: boolean;
      recovery_turn_number?: number;
    } = {},
  ): PromptAdmission {
    return this.#write((tx) => {
      const prepared = this.#prepare_attention(tx, conversation_id);
      const discarded: PromptDiscardedEventPayload[] = [];
      const decisions = messages.map((message) => {
        // A held message that carries a need goes only while the need still wants it.
        const validate = this.#participants.pre_dispatch_validate;
        const decision =
          validate === undefined
            ? new PromptDispatchDecision({ sender_message_id: message.sender_message_id })
            : synchronously(() => validate(tx, message.sender_message_id, this.integer_now()));
        let reason = decision.suppression_reason;
        const memory_notice =
          this.#participants.is_memory_notice?.(message.sender_message_id) ?? false;
        // An idle compaction and a direct message start a turn only where the owner's rule allows.
        const may_start_turn = this.#participants.may_start_turn;
        if (reason === null && may_start_turn !== undefined) {
          if (options.automatic_compaction)
            reason = may_start_turn(tx, conversation_id, null, 'idle_compaction');
          else if (message.sender != null)
            reason = may_start_turn(tx, conversation_id, message.sender, 'message');
        }
        if (
          reason === null &&
          memory_notice &&
          messages.some(
            (other) =>
              other.sender_message_id !== message.sender_message_id &&
              worker_step_ticket(tx, conversation_id, other.sender_message_id) !== null,
          )
        ) {
          reason = 'worker_memory_notice_included_in_step';
        }
        const recover = this.#participants.admit_recovery;
        if (reason === null && message.recovery_references.length > 0 && recover !== undefined) {
          reason = synchronously(() =>
            recover(
              tx,
              conversation_id,
              message.recovery_references,
              this.integer_now(),
              options.recovery_turn_number,
              message.sender_message_id,
            ),
          );
        }
        if (reason !== null) {
          const previous = tx.get<{ payload: string }>(
            "SELECT payload FROM conversation_events WHERE conversation_id=? AND kind='prompt_discarded' " +
              "AND json_extract(payload,'$.sender_message_id')=? ORDER BY sequence LIMIT 1",
            [conversation_id, message.sender_message_id],
          );
          if (previous === undefined) {
            discarded.push(
              new PromptDiscardedEventPayload({ ...message, suppression_reason: reason }),
            );
          } else {
            reason =
              (JSON.parse(previous.payload) as { suppression_reason?: string })
                .suppression_reason || reason;
          }
        }
        return new PromptDispatchDecision({
          sender_message_id: message.sender_message_id,
          suppression_reason: reason,
          is_manager_notice: decision.is_manager_notice,
          is_memory_notice: memory_notice,
        });
      });
      const admit_bound = this.#participants.admit_bound_recovery;
      const interruption_notice =
        options.recovery_turn_number === undefined ||
        admit_bound === undefined ||
        decisions.every((value) => value.suppression_reason !== null)
          ? null
          : synchronously(() =>
              admit_bound(
                tx,
                conversation_id,
                options.recovery_turn_number!,
                messages.some((message) => message.recovery_references.length > 0)
                  ? messages.flatMap((message, index) =>
                      decisions[index].suppression_reason === null
                        ? message.recovery_references
                        : [],
                    )
                  : null,
                messages.flatMap((message, index) =>
                  decisions[index].suppression_reason === null ? [message.sender_message_id] : [],
                ),
              ),
            );
      const lifecycle =
        decisions.length > 0 && decisions.every((value) => value.suppression_reason !== null)
          ? (options.lifecycle_if_all_suppressed ?? [])
          : [];
      if (discarded.length > 0 || lifecycle.length > 0) {
        const written = this.#insert_rows(tx, conversation_id, discarded, { lifecycle });
        if (discarded.length > 0) {
          this.#finish_attention(tx, conversation_id, prepared, written, this.integer_now());
        }
        this.#participate(tx, conversation_id, written);
      }
      return {
        value: { decisions, interruption_notice },
        payloads: discarded,
      };
    });
  }

  mark_held_sender_messages_leaving_queue(
    conversation_id: string,
    sender_message_ids: readonly string[],
  ): number {
    const ids = [...new Set(sender_message_ids)];
    if (ids.length === 0) {
      return 0;
    }
    return this.database.write((tx) => {
      const mark = this.#participants.mark_notices_leaving_queue;
      return mark === undefined
        ? 0
        : synchronously(() => mark(tx, conversation_id, ids, this.integer_now()));
    });
  }

  all_sender_messages_are_manager_notices(
    conversation_id: string,
    sender_message_ids: readonly (string | null)[],
  ): boolean {
    if (sender_message_ids.length === 0 || sender_message_ids.some((id) => id === null)) {
      return false;
    }
    const ids = [...new Set(sender_message_ids as readonly string[])];
    return this.database.read((sql) => {
      const read = this.#participants.all_are_notices;
      return read === undefined ? false : synchronously(() => read(sql, conversation_id, ids));
    });
  }

  record_background_task_started_in_transaction(
    tx: TransactionSql,
    conversation_id: string,
    task_id: string,
    task_description: string,
  ): void {
    tx.run(
      'INSERT OR REPLACE INTO conversation_background_tasks (conversation_id,task_id,task_description) VALUES (?,?,?)',
      [conversation_id, task_id, task_description],
    );
  }

  record_background_task_ended_in_transaction(
    tx: TransactionSql,
    conversation_id: string,
    task_id: string,
    run_id?: string,
  ): string | null {
    if (run_id !== undefined) {
      // A late outcome can settle an unreported removal, never a resumed task.
      const last = tx.get<{ run_id: string; task_status: string | null; task_description: string }>(
        `SELECT json_extract(payload,'$.run_id') AS run_id,
          json_extract(payload,'$.task_status') AS task_status,
          json_extract(payload,'$.task_description') AS task_description
         FROM conversation_events WHERE conversation_id=?
         AND kind IN ('background_task_started','background_task_ended')
         AND json_extract(payload,'$.task_id')=? ORDER BY sequence DESC LIMIT 1`,
        [conversation_id, task_id],
      );
      if (last?.run_id !== run_id) return null;
      if (last.task_status !== null)
        return last.task_status === 'unreported' ? last.task_description : null;
    }
    return (
      tx.get<{ task_description: string }>(
        'DELETE FROM conversation_background_tasks WHERE conversation_id=? AND task_id=? RETURNING task_description',
        [conversation_id, task_id],
      )?.task_description ?? null
    );
  }

  take_background_tasks_in_transaction(
    tx: TransactionSql,
    conversation_id: string,
    options: { task_ids?: readonly string[] | null } = {},
  ): readonly string[] {
    const rows = tx.all<{ task_id: string; task_description: string }>(
      'SELECT task_id,task_description FROM conversation_background_tasks WHERE conversation_id=? ORDER BY rowid',
      [conversation_id],
    );
    const taken = rows.filter(
      (row) => options.task_ids == null || options.task_ids.includes(row.task_id),
    );
    for (const row of taken) {
      tx.run('DELETE FROM conversation_background_tasks WHERE conversation_id=? AND task_id=?', [
        conversation_id,
        row.task_id,
      ]);
    }
    return taken.map((row) => row.task_description);
  }

  take_background_tasks(
    conversation_id: string,
    options: { task_ids?: readonly string[] | null } = {},
  ): readonly string[] {
    return this.#write((tx) => {
      const taken = this.take_background_tasks_in_transaction(tx, conversation_id, options);
      return { value: taken, payloads: [], always_announce: taken.length > 0 };
    });
  }

  update_work_metadata(
    conversation_ids: readonly string[],
  ): ReadonlyMap<string, readonly [string, string]> {
    if (conversation_ids.length === 0) return new Map();
    const ids = JSON.stringify(conversation_ids);
    return this.database.read((sql) => {
      const result = new Map<string, readonly [string, string]>();
      for (const row of sql.all<{
        conversation_id: string;
        backend_key: string;
        machine_id: string;
      }>(
        'SELECT conversation_id,backend_key,machine_id FROM conversations WHERE conversation_id IN (SELECT value FROM json_each(?))',
        [ids],
      ))
        result.set(row.conversation_id, [`${row.backend_key} conversation`, row.machine_id]);
      for (const row of sql.all<{ conversation_id: string; title: string; machine_id: string }>(
        'SELECT conversation_id,title,machine_id FROM tickets WHERE conversation_id IN (SELECT value FROM json_each(?))',
        [ids],
      ))
        result.set(row.conversation_id, [row.title, row.machine_id]);
      for (const row of sql.all<{ conversation_id: string; title: string; machine_id: string }>(
        "SELECT a.conversation_id,m.title,c.machine_id FROM conversations c JOIN agents a ON a.conversation_id=c.conversation_id JOIN managers m ON a.agent_key='manager_' || m.id WHERE c.conversation_id IN (SELECT value FROM json_each(?))",
        [ids],
      ))
        result.set(row.conversation_id, [row.title, row.machine_id]);
      return result;
    });
  }

  read_live_background_task_ids(): ReadonlyMap<string, readonly string[]> {
    return this.database.read((sql) => {
      const result = new Map<string, string[]>();
      for (const row of sql.all<{ conversation_id: string; task_id: string }>(
        'SELECT conversation_id,task_id FROM conversation_background_tasks ORDER BY conversation_id,rowid',
      )) {
        const ids = result.get(row.conversation_id) ?? [];
        ids.push(row.task_id);
        result.set(row.conversation_id, ids);
      }
      return result;
    });
  }

  conversation_ids_with_live_background_tasks(): ReadonlySet<string> {
    return new Set(this.read_live_background_task_ids().keys());
  }

  /** Why the Ticket rule refuses Panels' own work here, such as a timer turn, or null. */
  native_timer_turn_refusal(tx: ReadSql, conversation_id: string): string | null {
    return this.#participants.may_start_turn?.(tx, conversation_id, null, 'native_timer') ?? null;
  }

  /** One record keeps the child past the idle stop while any of its timers can fire. */
  reserve_native_timer_slot_in_transaction(tx: TransactionSql, conversation_id: string): void {
    if (this.native_timer_turn_refusal(tx, conversation_id) !== null) return;
    tx.run(
      'INSERT INTO conversation_native_timer_slots (conversation_id,machine_id,reserved_at) ' +
        'SELECT conversation_id,machine_id,? FROM conversations WHERE conversation_id=? ' +
        'ON CONFLICT(conversation_id) DO NOTHING',
      [this.integer_now(), conversation_id],
    );
  }

  release_native_timer_slot_in_transaction(tx: TransactionSql, conversation_id: string): void {
    tx.run('DELETE FROM conversation_native_timer_slots WHERE conversation_id=?', [
      conversation_id,
    ]);
  }

  release_native_timer_slot(conversation_id: string): void {
    this.#write((tx) => {
      this.release_native_timer_slot_in_transaction(tx, conversation_id);
      return { value: undefined, payloads: [] };
    });
  }

  /** Each slot, with the Ticket rule's refusal of timer turns there, or null. */
  read_native_timer_slots(): ReadonlyMap<string, string | null> {
    return this.database.read(
      (sql) =>
        new Map(
          sql
            .all<{ conversation_id: string }>(
              'SELECT conversation_id FROM conversation_native_timer_slots ORDER BY conversation_id',
            )
            .map(({ conversation_id }) => [
              conversation_id,
              this.native_timer_turn_refusal(sql, conversation_id),
            ]),
        ),
    );
  }

  attention_facts(
    conversation_ids: readonly string[],
  ): ReadonlyMap<string, ConversationAttentionFacts> {
    const ids = [...new Set(conversation_ids)];
    if (ids.length === 0) {
      return new Map();
    }
    return this.database.read(
      (sql) =>
        new Map(
          sql
            .all<{
              conversation_id: string;
              owner_read_through_sequence: number;
              latest_owner_message: number | null;
              has_live_background_task: number;
              last_turn_ending: string | null;
            }>(
              'SELECT c.conversation_id,c.owner_read_through_sequence,e.latest_owner_message,' +
                'EXISTS(SELECT 1 FROM conversation_background_tasks b WHERE b.conversation_id=c.conversation_id) AS has_live_background_task,' +
                "(SELECT CASE WHEN te.kind='turn_ended' THEN json_extract(te.payload,'$.ending') ELSE NULL END " +
                "FROM conversation_events te WHERE te.conversation_id=c.conversation_id AND te.kind IN ('prompt','turn_ended') " +
                'AND te.sequence>COALESCE((SELECT a.through_sequence FROM conversation_error_acknowledgements a ' +
                'WHERE a.conversation_id=c.conversation_id),0) ORDER BY te.sequence DESC LIMIT 1) AS last_turn_ending ' +
                'FROM conversations c LEFT JOIN (SELECT conversation_id,MAX(sequence) AS latest_owner_message ' +
                "FROM conversation_events WHERE kind='message_to_owner' GROUP BY conversation_id) e ON e.conversation_id=c.conversation_id " +
                `WHERE c.conversation_id IN (${ids.map(() => '?').join(',')}) ORDER BY c.conversation_id`,
              ids,
            )
            .map((row) => [
              row.conversation_id,
              {
                unread_message_to_owner:
                  row.latest_owner_message !== null &&
                  row.latest_owner_message > row.owner_read_through_sequence,
                last_turn_failed: row.last_turn_ending === 'failed',
                has_live_background_task: Boolean(row.has_live_background_task),
              },
            ]),
        ),
    );
  }

  read_answer_events_in_transaction(
    tx: TransactionSql,
    conversation_id: string,
    answer_id: string,
  ): readonly StoredConversationEvent[] {
    return tx
      .all<EventRow>(
        `SELECT ${EVENT_COLUMNS} FROM conversation_events WHERE conversation_id=? ` +
          "AND kind IN ('permission_answered','user_input_answered','answer_applied') " +
          "AND json_extract(payload,'$.answer_id')=? ORDER BY sequence",
        [conversation_id, answer_id],
      )
      .map(stored_event);
  }

  commit_backend_event<T>(
    writer: (tx: TransactionSql) => { result: T; written: readonly StoredConversationEvent[] },
    in_commit: RecordCommitParticipant<T> | null = null,
    options: { always_announce?: boolean } = {},
  ): AcceptedRecordEvent<T> {
    return this.#write((tx) => {
      let written: readonly StoredConversationEvent[] = [];
      const rollback_proofs: (() => boolean)[] = [];
      const take = (): T => {
        rollback_proofs.push(capture_savepoint_rollback(tx));
        const accepted = synchronously(() => writer(tx));
        written = accepted.written;
        return accepted.result;
      };
      const outcome =
        in_commit === null
          ? { result: take(), taken: true, written }
          : synchronously(() => in_commit(tx, take));
      // The executor participant rolls back its domain savepoint before it records
      // a refusal receipt. A take can therefore run without a committed event.
      if (!outcome.taken && rollback_proofs.some((rolled_back) => !rolled_back()))
        throw new Error('commit participant refused after taking the conversation event');
      const result = { ...outcome, written: outcome.taken ? written : [] };
      return {
        value: result,
        payloads: result.written.map((row) => row.payload),
        always_announce: options.always_announce,
      };
    });
  }

  diagnostics_expired(conversation_id: string): boolean {
    return this.database.read(
      (sql) =>
        sql.get('SELECT 1 FROM conversation_expired_ranges WHERE conversation_id=? LIMIT 1', [
          conversation_id,
        ]) !== undefined,
    );
  }

  sequence_expired(conversation_id: string, sequence: number): boolean {
    return this.database.read((sql) => {
      const row = sql.get<{ last_sequence: number }>(
        'SELECT last_sequence FROM conversation_expired_ranges ' +
          'WHERE conversation_id=? AND first_sequence<=? ORDER BY first_sequence DESC LIMIT 1',
        [conversation_id, sequence],
      );
      return row !== undefined && sequence <= row.last_sequence;
    });
  }

  reconcile_in_transaction(tx: TransactionSql, open_runs: ReadonlyMap<string, OpenRunTurn>): void {
    if (this.#participants.local_child_custody !== undefined && !this.#reconciliation_prepared)
      throw new Error('Local custody proofs must be prepared before reconciliation');
    const unresolved = read_unresolved_turns(tx, { include_custody_unavailable: true }).filter(
      (turn) =>
        !open_runs.has(turn.conversation_id) &&
        custody.read(tx, turn.conversation_id) !== undefined,
    );
    this.blocked_local_conversations.clear();
    for (const turn of unresolved) {
      const proof = this.#startup_source_proofs.get(turn.conversation_id);
      if (
        proof === undefined ||
        !custody.same(custody.read(tx, turn.conversation_id), proof.row) ||
        custody.is_ticket_conversation(tx, turn.conversation_id) !== proof.ticket_worker ||
        !custody.occurrence_matches(
          tx,
          turn.conversation_id,
          turn.occurrence_id,
          turn.runtime_epoch,
        )
      )
        this.blocked_local_conversations.add(turn.conversation_id);
    }
    for (const id of this.blocked_local_conversations) this.#startup_source_proofs.delete(id);
    const reconcile = this.#participants.reconcile_deployment;
    if (reconcile !== undefined) {
      synchronously(() =>
        reconcile(tx, this.integer_now(), {
          open_runs,
          blocked: unresolved.filter((turn) =>
            this.blocked_local_conversations.has(turn.conversation_id),
          ),
          proven: unresolved.filter(
            (turn) => !this.blocked_local_conversations.has(turn.conversation_id),
          ),
        }),
      );
    } else {
      // Deployment reconciliation imports evidence before rotating the epoch.
      // The standalone record still claims a fresh epoch when that owner is absent.
      tx.run(
        'INSERT INTO conversation_runtime_epoch VALUES (1,?) ON CONFLICT(singleton) ' +
          'DO UPDATE SET epoch=excluded.epoch',
        [randomUUID().replaceAll('-', '')],
      );
    }
    apply(tx, 'unsent_openers_released', this.integer_now());
    const ids = tx.all<{ conversation_id: string }>(
      'SELECT DISTINCT conversation_id FROM conversation_lifecycle_facts ' +
        "WHERE status IN ('intent','running','pending','answering') ORDER BY conversation_id",
    );
    for (const { conversation_id } of ids) {
      if (this.blocked_local_conversations.has(conversation_id)) continue;
      const facts = facts_after_restart(
        read_facts(tx, conversation_id),
        open_runs.get(conversation_id) ?? null,
      );
      if (facts.length === 0) {
        continue;
      }
      apply_facts(tx, conversation_id, facts);
      this.#settle_delivery(tx, conversation_id, facts);
      this.#participate(tx, conversation_id, []);
    }
    const startup = this.#participants.startup_participant;
    if (startup !== undefined) {
      for (const [conversation_id, payloads] of synchronously(() => startup(tx))) {
        this.#insert_rows(tx, conversation_id, payloads);
      }
    }
  }
}

/** Fill the fake/system representation gap before the Ticket's guarded ownership write. */
export function ensure_started_conversation_record(
  tx: TransactionSql,
  start: ResolvedConversationStart,
  options: { created_at: number; machine_id: string },
): void {
  const identity = identity_environment_json(
    start.role_materials?.identity_environment_variables ?? [],
  );
  const expected = [
    start.backend_key,
    start.workspace_folder,
    start.workspace_path_policy,
    start.role_materials?.role_text ?? null,
    identity,
    start.access,
    options.machine_id,
  ];
  tx.run(
    'INSERT OR IGNORE INTO conversations (conversation_id,backend_key,model,reasoning_effort,' +
      'workspace_folder,workspace_path_policy,role_text,identity_environment_variables,access,created_at,machine_id) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [
      start.conversation_id,
      start.backend_key,
      start.model,
      start.reasoning_effort,
      start.workspace_folder,
      start.workspace_path_policy,
      start.role_materials?.role_text ?? null,
      identity,
      start.access,
      options.created_at,
      options.machine_id,
    ],
  );
  const row = tx.get<
    Pick<
      ConversationRow,
      | 'backend_key'
      | 'workspace_folder'
      | 'workspace_path_policy'
      | 'role_text'
      | 'identity_environment_variables'
      | 'access'
    > & { machine_id: string }
  >(
    'SELECT backend_key,workspace_folder,workspace_path_policy,role_text,identity_environment_variables,access,machine_id ' +
      'FROM conversations WHERE conversation_id=?',
    [start.conversation_id],
  );
  const actual =
    row === undefined
      ? null
      : [
          row.backend_key,
          row.workspace_folder,
          row.workspace_path_policy,
          row.role_text,
          row.identity_environment_variables,
          row.access,
          row.machine_id,
        ];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `conversation ${start.conversation_id} started with values that differ from its durable record`,
    );
  }
}

function identity_environment_json(environment: readonly (readonly [string, string])[]): string {
  if (environment.some(([name]) => name === LAUNCH_TOKEN_ENVIRONMENT_NAME))
    throw new Error('launch tokens are transient and cannot be stored in a conversation');
  return JSON.stringify(environment);
}
