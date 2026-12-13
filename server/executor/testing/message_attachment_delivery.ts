/** A Manager's CLI, both HTTP paths, and a remote Worker's command share one test Home. */
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Database } from '../../core/database/contracts.ts';
import type { FastifyInstance } from 'fastify';
import { expect, vi } from 'vitest';
import { issue_launch_token } from '../../agent_identity/data.ts';
import { CliFailure } from '../../cli/errors.ts';
import { run as run_cli } from '../../cli/main.ts';
import { ConversationStartRequest } from '../../conversation/contracts.ts';
import { ConversationStore } from '../../conversation/record/data/store.ts';
import { SqliteProcessConversationSystem } from '../../conversation/system.ts';
import {
  for_every_built_in_backend,
  registry_of_factories,
} from '../../drivers/testing/registry.ts';
import {
  HOME_MACHINE_ID,
  ORIGINAL_MAC_MACHINE_ID,
  type ExecutorIdentity,
} from '../../execution_identity.ts';
import {
  issue_home_machine_credential,
  register_machine,
} from '../../machines/executor_credentials.ts';
import { configure_conversation_start, worker_resolve } from '../../runtime/conversation_start.ts';
import { create } from '../../tests/ticket_fixture.ts';
import { write_credential } from '../credential_file.ts';
import { MAX_ENVELOPE_BYTES } from '../configuration.ts';
import type { HomeExecutor } from '../home_transport.ts';
import { AgentGateway } from '../machine/ipc/gateway.ts';
import { GatewayOutbox } from '../machine/ipc/outbox.ts';
import type { GatewayOptions } from '../machine/ipc/contracts.ts';
import type { MachineRunningChild } from '../machine/runner/contracts.ts';
import { OutboxStore } from '../machine/storage/outbox.ts';
import { MachineHttpClient } from '../machine/transport/http.ts';
import { encode_bounded } from '../protocol.ts';
import type { HomeExecutorRegistry } from '../registry.ts';
import type {
  ChildCommand,
  CommandOutcome,
  LeaseRequest,
  QueuedEnvelope,
} from '../wire.generated.ts';
import { connected_input_commands, prove_command_download } from './prompt_input_delivery.ts';

export function attachment_test_core(database: Database, registry: HomeExecutorRegistry) {
  const endpoint = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
  database.write((tx) =>
    tx.run('INSERT INTO conversation_runtime_epoch VALUES (1,?)', ['attachment-runtime']),
  );
  const store = new ConversationStore(database, { integer_now: () => 100 });
  const remote = registry.as_factory();
  configure_conversation_start(database, {
    db_path: endpoint.db_path,
    workspace_root: dirname(endpoint.db_path),
  });
  return new SqliteProcessConversationSystem({
    store,
    backend_registry: registry_of_factories(for_every_built_in_backend(() => remote)),
    message_files: endpoint.message_files,
    delivery_model_refusal: () => null,
    execution_refusal: () => null,
  });
}

export async function prove_message_attachment_delivery(
  app: FastifyInstance,
  database: Database,
  registry: HomeExecutorRegistry,
  core: SqliteProcessConversationSystem,
  receiver: MachineHttpClient,
  lease: LeaseRequest & { identity: ExecutorIdentity },
) {
  const started = performance.now();
  const root = dirname(registry.db_path);
  const remote = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
  const receiver_id = 'remote-attachment-worker';
  const sender_id = 'attachment-manager';
  const manager = { kind: 'manager' as const, id: 'm_attachments' };
  const sender_identity = { ...lease.identity, executor_incarnation: randomUUID() };
  const sender_child = {
    executor_incarnation: sender_identity.executor_incarnation,
    child_id: randomUUID(),
    conversation_id: sender_id,
  };
  const sender_root = join(root, 'attachment-sender');
  const owned = { deadline: performance.now() / 1000 + 10 };
  const credential_file = join(sender_root, 'credential.json');
  const credential = database.write((tx) => issue_home_machine_credential(tx, process.platform));
  await write_credential(credential_file, credential.credential);
  const sender = new MachineHttpClient(receiver.server_url, HOME_MACHINE_ID, sender_identity);
  const spool = await OutboxStore.open(
    join(sender_root, 'spool'),
    { monotonic: () => performance.now() / 1000, now_ns: () => BigInt(Date.now()) * 1_000_000n },
    owned,
    (error) => {
      throw error;
    },
  );
  let most_recent: QueuedEnvelope | undefined;
  class ConnectedOutbox extends GatewayOutbox {
    override async add(...args: Parameters<GatewayOutbox['add']>) {
      const envelope = await super.add(...args);
      most_recent = envelope;
      const receipt = await relay(envelope);
      await spool.acknowledge(
        receipt.submission_id,
        spool.sender_id,
        Buffer.from(encode_bounded(receipt, 'AcceptanceReceipt')),
        () => this.notify_confirmed(receipt),
      );
      return envelope;
    }
  }
  async function relay(envelope: QueuedEnvelope) {
    const reply = await sender.post_items(sender_id, {
      sender_id: envelope.sender_id,
      items: [{ envelope, sender_refusal: null }],
    });
    expect(reply.stop).toBeNull();
    return reply.receipts[0]!;
  }
  const gateway = new AgentGateway({
    runner: {
      admission_stopped: false,
      authenticate: (id, capability) => {
        expect([id, capability]).toEqual([sender_child.child_id, 'fixture-capability']);
        return {
          reference: sender_child,
          active_turn: null,
          owner: manager,
        } as MachineRunningChild;
      },
      source_work: async (_reference, work) => work(),
      seal_admission() {},
      async quiesce() {
        throw new Error('No quiescence request');
      },
    },
    outbox: new ConnectedOutbox(spool),
    presence: {} as GatewayOptions['presence'],
    client: sender,
    request_exit() {},
    async settle_catalogs() {},
    on_failure(error) {
      throw error;
    },
  });
  const machine_environment = {
    PLAN_EXECUTOR_ROOT: sender_root,
    PLAN_EXECUTOR_CHILD_ID: sender_child.child_id,
    PLAN_EXECUTOR_CAPABILITY: 'fixture-capability',
  };
  const cli = async (args: string[], environment: NodeJS.ProcessEnv) => {
    const result = await run_cli(args, environment, async () => Buffer.alloc(0));
    if (result.exit_code !== 0) throw new CliFailure(result);
    return result;
  };
  const status = async (id: string, environment: NodeJS.ProcessEnv) =>
    JSON.parse((await cli(['message', 'status', id, '--json'], environment)).stdout);
  const send_args = (target: string, text: string, paths: string[], mode: string) => [
    'send-message',
    '--ticket',
    target,
    '--mode',
    mode,
    '--message',
    text,
    ...paths.flatMap((path) => ['--file', path]),
  ];
  const run = async (
    target: string,
    text: string,
    environment: NodeJS.ProcessEnv,
    paths: string[] = [],
    mode = 'queue',
  ) =>
    JSON.parse(
      (await cli([...send_args(target, text, paths, mode), '--json'], environment)).stdout,
    );
  const relay_text = (args: string[]) => cli(args, machine_environment);
  const expect_relay_line = (output: Awaited<ReturnType<typeof relay_text>>, line: string) =>
    expect(output).toMatchObject({ exit_code: 0, stdout: line + '\n', stderr: '' });
  const expect_relay_status = async (id: string, line: string) =>
    expect_relay_line(await relay_text(['message', 'status', id]), line);
  let target: { kind: 'ticket'; id: string };
  const deliveries = () =>
    database.read((sql) =>
      sql.all<{ submission_id: string; state: string }>(
        'SELECT submission_id,state FROM recipient_deliveries WHERE conversation_id=? ORDER BY delivery_order',
        [receiver_id],
      ),
    );
  let after = 0;
  let receiver_sequence = 0;
  const receiver_sender = randomUUID();
  async function next_prompt(): Promise<ChildCommand> {
    let child: ChildCommand | undefined;
    const deadline = performance.now() + 4000;
    while (!child) {
      expect(performance.now()).toBeLessThan(deadline);
      const reply = await remote.mailbox.poll(lease.identity, after, 1);
      for (const command of reply.commands) {
        after = Math.max(after, command.command_sequence);
        if (command.child_command?.child.conversation_id !== receiver_id) continue;
        if (command.child_command.operation === 'write_prompt') child = command.child_command;
        if (command.child_command.operation === 'start') await report(command.child_command);
      }
    }
    return child;
  }
  const report = (
    command: ChildCommand,
    outcome?: Parameters<typeof remote.record_outcomes>[1]['outcomes'][number]['child_outcome'],
  ) =>
    remote.record_outcomes(lease.identity, {
      outcomes: [
        {
          command_id: command.command_id,
          child_outcome: outcome ?? {
            command_id: command.command_id,
            child: command.child,
            disposition: 'succeeded',
            result:
              command.operation === 'write_prompt'
                ? {
                    kind: 'prompt_accepted',
                    composed_content_delivered: true,
                    agent_acceptance_proven: true,
                  }
                : {},
          },
          model_list: null,
        },
      ],
    });
  async function end_turn(command: ChildCommand): Promise<void> {
    const sequence = ++receiver_sequence;
    const envelope: QueuedEnvelope = {
      conversation_id: receiver_id,
      sender_id: receiver_sender,
      submission_id: 'attachment-worker-turn-' + sequence,
      sequence,
      file_dependencies: [],
      kind: 'backend_event',
      payload: {
        child: command.child,
        turn: command.turn,
        method: 'turn_ended',
        arguments: { ending: 'completed' },
      },
    };
    const response = await receiver.post_items(receiver_id, {
      sender_id: receiver_sender,
      items: [{ envelope, sender_refusal: null }],
    });
    expect(response.receipts[0]?.result).toMatchObject({ applied: true });
  }
  try {
    await sender.ensure_credential(credential_file);
    expect('error' in (await sender.lease({ ...lease, identity: sender_identity }))).toBe(false);
    const ticket = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
    target = { kind: 'ticket', id: ticket.id };
    await core.start_conversation(
      new ConversationStartRequest({
        ...worker_resolve(database, ticket),
        conversation_id: receiver_id,
      }),
    );
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,machine_id) VALUES (?,'codex',?,'full',0,?)",
        [sender_id, root, HOME_MACHINE_ID],
      );
      tx.run(
        "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) VALUES (?,'Attachment Manager','project_vylo','codex','gpt-6.1-sol',0,0)",
        [manager.id],
      );
      tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [
        'manager_' + manager.id,
        sender_id,
      ]);
      tx.run('INSERT INTO executor_child_assignments VALUES (?,?,?,?,?,?,NULL)', [
        sender_child.executor_incarnation,
        sender_child.child_id,
        sender_id,
        manager.kind,
        manager.id,
        Date.now(),
      ]);
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [receiver_id, ticket.id]);
    });
    await gateway.start(join(sender_root, 'run', 'executor.sock'));
    const direct = {
      PLAN_SERVER_URL: 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port,
      PLAN_LAUNCH_TOKEN: issue_launch_token(database, sender_id),
    };
    expect(await run(ticket.id, 'plain HTTP text', direct)).toMatchObject({ fate: 'accepted' });
    const text_prompt = await next_prompt();
    await report(text_prompt);

    const files = new Map([
      ['first.html', Buffer.from('<h1>First</h1>')],
      ['second.html', Buffer.from('<h1>Second</h1>')],
      [
        'image.png',
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r9sAAAAASUVORK5CYII=',
          'base64',
        ),
      ],
    ]);
    const paths = await Promise.all(
      [...files].map(async ([name, bytes]) => {
        const path = join(sender_root, name);
        await writeFile(path, bytes);
        return path;
      }),
    );
    const file_send = await relay_text(send_args(ticket.id, 'Manager files', paths, 'steer'));
    const original = most_recent!;
    const file_message_id = original.submission_id;
    expect_relay_line(
      file_send,
      `accepted for delivery · ${file_message_id} · Queued until the current turn ends because this message has attachments`,
    );
    expect((await relay(original)).result).toMatchObject({
      fate: 'accepted',
      queue_reason: 'attachment',
    });

    // A one-frame VP9 WebM followed by a valid EBML Void larger than the command limit.
    const clip = Buffer.from(
      'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggEY7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpSrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDMWVK5ryK4BAAAAAAAAP9eBAXPFiN2Q118Nc3X8nIEAIrWcg3VuZIiBAIaFVl9WUDmDgQEj44OEO5rKAOCQsIEQuoEQmoECVbCEVbmBARJUw2fbc3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS43LjEwM3NztmPAi2PFiN2Q118Nc3X8Z8ilRaOHRU5DT0RFUkSHmExhdmM2MS4xOS4xMDEgbGlidnB4LXZwOR9DtnWl54EAo6CBAACAgkmDQgAA8AD2ADgkHBhKAAAwYAAAEL///UiMAA==',
      'base64',
    );
    const padding_size = Buffer.alloc(5);
    padding_size[0] = 0xec;
    padding_size.writeUInt32BE(0x10000000 + MAX_ENVELOPE_BYTES, 1);
    const video = Buffer.concat([clip, padding_size, Buffer.alloc(MAX_ENVELOPE_BYTES)]);
    const video_path = join(sender_root, 'large.webm');
    await writeFile(video_path, video);
    // Advance the stored lease age without a live machine or a wall-clock wait.
    database.write((tx) =>
      tx.run('UPDATE machine_presence SET last_lease_at_ms=0 WHERE machine_id=?', [
        ORIGINAL_MAC_MACHINE_ID,
      ]),
    );
    const machine_send = await relay_text(
      send_args(ticket.id, 'queued video', [video_path], 'queue'),
    );
    const machine_message_id = most_recent!.submission_id;
    const waiting = await status(machine_message_id, machine_environment);
    expect(waiting).toMatchObject({
      message_id: machine_message_id,
      outcome: 'waiting_for_machine',
      machine_waiting_reason: expect.stringMatching(/^Waiting for .+/),
    });
    expect_relay_line(
      machine_send,
      `accepted for delivery · ${machine_message_id} · ${waiting.machine_waiting_reason}`,
    );
    expect((await cli(['message', 'status', machine_message_id], direct)).stdout).toContain(
      waiting.machine_waiting_reason,
    );
    expect('error' in (await receiver.lease(lease))).toBe(false);
    const plain = await run(ticket.id, 'plain HTTP file', direct, [paths[0]!], 'steer');
    expect(plain).toMatchObject({ fate: 'accepted', queue_reason: 'attachment' });

    await expect(
      run(ticket.id, 'missing file', machine_environment, [
        paths[0]!,
        join(sender_root, 'absent.html'),
      ]),
    ).rejects.toBeInstanceOf(CliFailure);
    const pinned = database.read((sql) =>
      sql.all<{ upload_id: string; state: string }>(
        'SELECT upload_id,state FROM conversation_video_uploads WHERE sender_message_id=?',
        [file_message_id],
      ),
    );
    expect(pinned.map((row) => row.state)).toEqual(['linked', 'linked', 'linked']);
    expect(
      deliveries()
        .map((row) => row.submission_id)
        .slice(1),
    ).toEqual([
      receiver_id + ':' + file_message_id,
      receiver_id + ':' + machine_message_id,
      receiver_id + ':' + plain.message_id,
    ]);
    await vi.waitFor(() =>
      expect(
        deliveries()
          .slice(1)
          .map((row) => row.state),
      ).toEqual(['held', 'held', 'held']),
    );
    await expect_relay_status(
      file_message_id,
      `held for a later turn · ${file_message_id} · Queued until the current turn ends because this message has attachments`,
    );
    expect(await status(plain.message_id, direct)).toMatchObject({
      message_id: plain.message_id,
      outcome: 'held',
      queue_reason: 'attachment',
    });
    const other_sender = {
      ...direct,
      PLAN_LAUNCH_TOKEN: issue_launch_token(database, receiver_id),
    };
    for (const id of [file_message_id, plain.message_id]) {
      await expect(status(id, other_sender)).rejects.toThrow('No message receipt');
    }

    await end_turn(text_prompt);
    const expected = [
      ...files,
      ['large.webm', video] as const,
      ['first.html', files.get('first.html')!] as const,
    ];
    const command = await next_prompt();
    expect(command.arguments).toMatchObject({ kind: 'write_prompt', sender_message_count: 3 });
    const outcome = await prove_command_download(receiver, command, root, async (store, pieces) => {
      const attached = pieces.filter((piece) => 'stored_file_id' in piece && 'file_name' in piece);
      expect(attached.map((piece) => piece.file_name)).toEqual(expected.map(([name]) => name));
      for (const [index, piece] of attached.entries()) {
        expect('byte_count' in piece).toBe(true);
        expect(await readFile(store.path_of(receiver_id, piece.stored_file_id))).toEqual(
          expected[index]![1],
        );
      }
    });
    expect(outcome).toMatchObject({ disposition: 'succeeded' });
    await report(command, outcome);
    await end_turn(command);
    await vi.waitFor(() =>
      expect(deliveries().map((row) => row.state)).toEqual([
        'delivered',
        'delivered',
        'delivered',
        'delivered',
      ]),
    );
    await expect_relay_status(file_message_id, `delivered · ${file_message_id}`);
    // The prompt receipt also scopes a direct HTTP send after journal retention ends.
    database.write((tx) =>
      tx.run('DELETE FROM recipient_deliveries WHERE submission_id=?', [
        receiver_id + ':' + plain.message_id,
      ]),
    );
    expect(await status(plain.message_id, direct)).toEqual({
      message_id: plain.message_id,
      outcome: 'delivered',
    });
    await expect(status(plain.message_id, other_sender)).rejects.toThrow('No message receipt');

    const refused = await run(ticket.id, 'Fail before native send', machine_environment);
    const refusal_command = await next_prompt();
    expect(await status(refused.message_id, machine_environment)).toEqual({
      message_id: refused.message_id,
      outcome: 'pending',
    });
    await report(refusal_command, {
      command_id: refusal_command.command_id,
      child: refusal_command.child,
      disposition: 'refused',
      result: {
        error_type: 'PromptWriteRefused',
        error_message: 'Fixture could not verify an attachment',
      },
    });
    await vi.waitFor(async () =>
      expect(await status(refused.message_id, machine_environment)).toMatchObject({
        message_id: refused.message_id,
        outcome: 'refused',
        reason: expect.stringContaining('Fixture could not verify an attachment'),
      }),
    );
    await expect_relay_status(
      refused.message_id,
      `delivery refused · ${refused.message_id} · Fixture could not verify an attachment`,
    );

    const uncertain = await run(ticket.id, 'Lose native acknowledgment', machine_environment);
    expect(uncertain.fate).toBe('accepted');
    const uncertain_command = await next_prompt();
    await report(uncertain_command, {
      command_id: uncertain_command.command_id,
      child: uncertain_command.child,
      disposition: 'uncertain',
      result: {
        error_type: 'PromptWriteFailed',
        error_message: 'Fixture lost the native acknowledgment',
      },
    });
    await vi.waitFor(async () =>
      expect(await status(uncertain.message_id, direct)).toMatchObject({
        message_id: uncertain.message_id,
        outcome: 'uncertain',
      }),
    );
    await expect_relay_status(uncertain.message_id, `delivery uncertain · ${uncertain.message_id}`);

    const linux_started = performance.now();
    const grant = database.write((tx) => register_machine(tx, 'Linux attachment fixture', 'linux'));
    const linux = await registry.ensure(grant.machine_id);
    const linux_identity = { ...lease.identity, executor_incarnation: randomUUID() };
    const peer = new MachineHttpClient(receiver.server_url, grant.machine_id, linux_identity);
    const linux_credential = join(sender_root, 'linux-credential.json');
    await write_credential(linux_credential, grant.credential);
    const conversation_id = 'linux-attachment-worker';
    let cursor = 0;
    async function next_linux(operation: ChildCommand['operation']): Promise<ChildCommand> {
      const deadline = performance.now() + 5000;
      for (;;) {
        expect(performance.now()).toBeLessThan(deadline);
        const batch = await linux.mailbox.poll(linux_identity, cursor, 1);
        for (const command of batch.commands) {
          cursor = command.command_sequence;
          if (command.child_command?.child.conversation_id !== conversation_id) continue;
          if (command.child_command.operation === 'start')
            await publish(command.child_command, {
              command_id: command.command_id,
              child: command.child_command.child,
              disposition: 'succeeded',
              result: {},
            });
          if (command.child_command.operation === operation) return command.child_command;
        }
      }
    }
    const publish = (command: ChildCommand, child_outcome: CommandOutcome) =>
      linux.record_outcomes(linux_identity, {
        outcomes: [{ command_id: command.command_id, child_outcome, model_list: null }],
      });
    try {
      await peer.ensure_credential(linux_credential);
      expect(
        'error' in
          (await peer.lease({ ...lease, identity: linux_identity, prepare_steer_files: true })),
      ).toBe(false);
      const linux_ticket = create(database, { machine_id: grant.machine_id });
      await core.start_conversation(
        new ConversationStartRequest({
          ...worker_resolve(database, linux_ticket),
          conversation_id,
        }),
      );
      database.write((tx) =>
        tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [
          conversation_id,
          linux_ticket.id,
        ]),
      );
      const idle = await run(linux_ticket.id, 'Linux idle file', direct, [paths[0]!], 'steer');
      const prompt = await next_linux('write_prompt');
      const native = connected_input_commands(
        peer,
        prompt.child,
        root,
        async (store, pieces, mode) => {
          const expected = mode === 'prompt' ? [[...files][0]!] : [...files];
          const attachments = pieces.filter((piece) => 'stored_file_id' in piece);
          expect(attachments.map((piece) => piece.file_name)).toEqual(
            expected.map(([name]) => name),
          );
          for (const [index, attachment] of attachments.entries())
            expect(
              await readFile(store.path_of(conversation_id, attachment.stored_file_id)),
            ).toEqual(expected[index]![1]);
        },
      );
      try {
        await publish(prompt, await native.run(prompt));
        await vi.waitFor(async () =>
          expect(await status(idle.message_id, direct)).toMatchObject({ outcome: 'delivered' }),
        );
        const sent = await run(
          linux_ticket.id,
          'Linux active files',
          machine_environment,
          paths,
          'steer',
        );
        const prepare = await next_linux('prepare_steer_files');
        expect(await status(sent.message_id, machine_environment)).toMatchObject({
          outcome: 'preparing_files',
        });
        await publish(prepare, await native.run(prepare));
        const active = await next_linux('steer');
        expect(active.turn).toEqual(prompt.turn);
        expect(active.arguments).toMatchObject({ prepared_files_command_id: prepare.command_id });
        const outcome = await native.run(active);
        expect(outcome).toMatchObject({
          disposition: 'succeeded',
          result: { kind: 'steer_accepted' },
        });
        await publish(active, outcome);
        expect(await native.run(active)).toEqual(outcome);
        expect(native.steer).toHaveBeenCalledOnce();
        expect(await relay(most_recent!)).toMatchObject({
          submission_id: sent.message_id,
          result: { fate: 'accepted' },
        });
        await vi.waitFor(async () =>
          expect(await status(sent.message_id, machine_environment)).toMatchObject({
            outcome: 'delivered',
          }),
        );
      } finally {
        await native.close();
      }
    } finally {
      await peer.stop({ deadline: performance.now() / 1000 + 5 });
      console.info('LINUX_ATTACHMENT_BOUNDARY', {
        elapsed_ms: Math.round(performance.now() - linux_started),
        extra_hosts: 0,
      });
    }

    const previous = most_recent!;
    const legacy = {
      ...previous,
      sequence: Number(previous.sequence) + 1,
      submission_id: randomUUID(),
    };
    legacy.payload = {
      ...previous.payload,
      arguments: {
        body: {
          target,
          message: 'old machine',
          files: [{ file_name: 'first.html', data: files.get('first.html')!.toString('base64') }],
        },
      },
    };
    expect(await relay(legacy)).toMatchObject({
      disposition: 'refused',
      result: { error: { message: expect.stringContaining('Update the sending machine') } },
    });
    const refused_id = randomUUID();
    const ready = await sender.upload_message_attachment(
      sender_child,
      target,
      refused_id,
      'valid-before-refusal.html',
      4,
      (async function* () {
        yield Buffer.from('safe');
      })(),
      AbortSignal.timeout(2000),
    );
    expect(
      await relay({
        ...legacy,
        sequence: Number(legacy.sequence) + 1,
        submission_id: refused_id,
        payload: {
          ...original.payload,
          arguments: {
            body: {
              target,
              message: 'invalid attachment group',
              attachment_upload_ids: [ready.upload_id, pinned[0]!.upload_id],
            },
          },
        },
      }),
    ).toMatchObject({
      disposition: 'refused',
      result: { error: { message: expect.stringContaining('another submission') } },
    });
    expect(
      database.read((sql) =>
        sql.get<{ state: string }>(
          'SELECT state FROM conversation_video_uploads WHERE upload_id=?',
          [String(ready.upload_id)],
        ),
      )?.state,
    ).toBe('ready');
  } finally {
    await gateway.stop({ deadline: performance.now() / 1000 + 5 });
    await spool.stop({ deadline: performance.now() / 1000 + 5 });
    await sender.stop({ deadline: performance.now() / 1000 + 5 });
    console.info('MESSAGE_ATTACHMENT_BOUNDARY', {
      total_ms: performance.now() - started,
      extra_http_hosts: 0,
    });
  }
}
