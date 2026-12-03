import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { PROTOCOL_VERSION } from '../execution_configuration.ts';
/** Real file operations with one virtual transfer timer and narrow OS-failure seams. */
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { mkdir, writeFile, unlink, rename } from 'node:fs/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { Readable } from 'node:stream';
import { fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { file_fixture, held_upload } from './testing/files.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { FILE_TRANSFER_STALL_SECONDS } from './configuration.ts';
import { ExecutorValidationError } from './protocol.ts';
import { PlannerError } from '../core/contracts.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { require_manager_files_machine } from './data/inbox.ts';
import { FileCleanupError, copy_verified, directory_descriptor, unlink_at } from './files.ts';

const faults = vi.hoisted(() => ({
  missing_proc: false,
  close_error: null as Error | null,
  handoff_error: null as Error | null,
  handoff_fd: null as number | null,
  root: '',
  outside: '',
  swapped: false,
  outside_reads: 0,
  handles: [] as import('node:fs/promises').FileHandle[],
}));
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  return {
    ...actual,
    lstatSync: ((...args: Parameters<typeof actual.lstatSync>) => {
      const status = Reflect.apply(actual.lstatSync, actual, args);
      if (faults.root && String(args[0]) === faults.root && !faults.swapped) {
        actual.renameSync(faults.root, faults.root + '-held');
        actual.symlinkSync(faults.outside, faults.root, 'dir');
        faults.swapped = true;
      }
      return status;
    }) as typeof actual.lstatSync,
  };
});
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      if (faults.missing_proc && /^\/proc\/self\/fd\/\d+\/\.$/.test(path))
        throw Object.assign(new Error('fixture missing procfs'), { code: 'ENOENT' });
      const handle = await actual.open(...args),
        close = handle.close.bind(handle),
        read = handle.read.bind(handle);
      if (faults.handoff_error && path.endsWith('/handoff'))
        faults.handoff_fd = Number(path.split('/')[4]);
      faults.handles.push(handle);
      handle.read = ((...values: unknown[]) => {
        if (faults.outside && readlinkSync(`/proc/self/fd/${handle.fd}`).startsWith(faults.outside))
          faults.outside_reads++;
        return Reflect.apply(read, handle, values);
      }) as typeof handle.read;
      handle.close = async () => {
        const descriptor = handle.fd;
        await close();
        if (faults.handoff_error && faults.handoff_fd === descriptor) {
          const failure = faults.handoff_error;
          faults.handoff_error = null;
          faults.handoff_fd = null;
          throw failure;
        }
        if (faults.close_error && path.includes('/.tmp-')) {
          const failure = faults.close_error;
          faults.close_error = null;
          throw failure;
        }
      };
      return handle;
    },
  };
});
const identity = {
  protocol_version: PROTOCOL_VERSION,
  application_revision: 'fixture',
  spool_format_version: 5,
  executor_incarnation: '11111111-1111-4111-8111-111111111111',
  connection_generation: 0,
};
const child = {
  executor_incarnation: identity.executor_incarnation,
  child_id: 'child',
  conversation_id: 'c',
};
const content = Buffer.from('result bytes');
const manifest = {
  scope: 'ticket' as const,
  owner_id: 'ticket-1',
  relative_path: 'out/worktree',
  sha256: createHash('sha256').update(content).digest('hex'),
  byte_count: content.byteLength,
};
const worlds: ReturnType<typeof file_fixture>[] = [];
function world() {
  const database = fixture(),
    path = fixture_path(database);
  database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES ('c','codex','fixture','/tmp','full',1760000000)",
    );
    tx.run('INSERT INTO machine_presence(machine_id,executor_incarnation) VALUES (?,?)', [
      ORIGINAL_MAC_MACHINE_ID,
      identity.executor_incarnation,
    ]);
    tx.run(
      'INSERT INTO executor_incarnations(executor_incarnation,machine_id,first_leased_at_ms) VALUES (?,?,?)',
      [identity.executor_incarnation, ORIGINAL_MAC_MACHINE_ID, 1760000000000],
    );
    tx.run(
      "INSERT INTO machine_runs(conversation_id,executor_incarnation,child_id,principal_kind,principal_id,turn_number,delivery_uncertain,stop_state) VALUES (?,?,?,'ticket','ticket-1',1,0,'open')",
      ['c', identity.executor_incarnation, 'child'],
    );
    tx.run(
      "INSERT INTO executor_child_assignments VALUES (?,?,?,'ticket','ticket-1',1760000000000,NULL)",
      [identity.executor_incarnation, 'child', 'c'],
    );
  });
  const owned = file_fixture(database, path);
  worlds.push(owned);
  return { ...owned, path, database };
}
function contains(error: unknown, original: unknown): boolean {
  return (
    error === original ||
    (error instanceof AggregateError && error.errors.some((value) => contains(value, original)))
  );
}
afterEach(async () => {
  vi.useRealTimers();
  for (const { service, media, mailbox } of worlds.splice(0)) {
    media.abort();
    await service.stop({ deadline: performance.now() / 1000 + 5 }).catch(() => {});
    await mailbox.stop({ deadline: performance.now() / 1000 + 5 });
  }
  expect(faults.handles.every((handle) => handle.fd === -1)).toBe(true);
  faults.handles = [];
  faults.missing_proc = false;
  faults.close_error = null;
  faults.handoff_error = null;
  faults.handoff_fd = null;
  faults.root = '';
  faults.outside = '';
  faults.swapped = false;
  faults.outside_reads = 0;
});

test('the exported stall destroys the silent Readable before return and completes real cleanup', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { service } = world();
  const held = held_upload(content.subarray(0, 5));
  const destroyed = vi.spyOn(held.chunks, 'destroy');
  const returned = vi.spyOn(held.chunks[Symbol.asyncIterator](), 'return');
  let replied = false;
  const receipt = service
    .upload(identity, manifest.sha256, { manifest, child }, manifest.byte_count, held.chunks)
    .then(
      () => {
        replied = true;
        return null;
      },
      (error) => {
        replied = true;
        return error;
      },
    );
  try {
    await Promise.race([
      held.entered,
      receipt.then(() => {
        throw new Error('upload ended before pending next');
      }),
    ]);
    await vi.advanceTimersByTimeAsync((FILE_TRANSFER_STALL_SECONDS - 1) * 1000);
    expect(replied).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await receipt).toMatchObject({
      code: 'retry_later',
      message: 'the upload stopped moving; send it again',
    });
    expect(held.calls).toBe(2);
    const stopped = await service
      .stop({ deadline: performance.now() / 1000 + 5 })
      .catch((error) => error);
    const joined = await service.settled().catch((error) => error);
    expect(joined).toBe(stopped);
    if (joined !== undefined) expect(contains(joined, await receipt)).toBe(true);
    await held.closed;
    expect(destroyed.mock.invocationCallOrder[0]).toBeLessThan(
      returned.mock.invocationCallOrder[0]!,
    );
    expect(held.chunks.destroyed).toBe(true);
    expect(faults.handles.every((handle) => handle.fd === -1)).toBe(true);
    await expect(
      service.upload(identity, manifest.sha256, { manifest, child }, 12, held.chunks),
    ).rejects.toMatchObject({ name: 'ServerLifecycleError' });
    expect(held.returns).toBe(1);
    expect(readdirSync(service.staging).filter((name) => name.startsWith('.incoming-'))).toEqual(
      [],
    );
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    held.chunks.destroy();
    await held.closed;
  }
});

test('private roots and missing procfs refuse before content intake', async () => {
  const { service, staging } = world(),
    next = vi.fn(async () => ({ value: content, done: false }));
  await expect(
    staging.file_target({ ...manifest, relative_path: 'worktree/private' }),
  ).rejects.toThrow('Ticket worktree is private');
  const before = existsSync(service.staging) ? readdirSync(service.staging).sort() : [];
  faults.missing_proc = true;
  try {
    const error = await service
      .upload(identity, manifest.sha256, { manifest, child }, 12, {
        [Symbol.asyncIterator]: () => ({ next }),
        destroy() {},
      })
      .catch((error) => error);
    expect(error).toBeInstanceOf(ExecutorValidationError);
    expect(error.cause).toMatchObject({ code: 'ENOENT' });
    expect(next).not.toHaveBeenCalled();
    expect(existsSync(service.staging) ? readdirSync(service.staging).sort() : []).toEqual(before);
  } finally {
    faults.missing_proc = false;
  }
});

test('a late Readable destroy failure stays owned after local incoming cleanup', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { service } = world(),
    held = held_upload(content.subarray(0, 5));
  const late = new Error('fixture late source cleanup');
  let complete: ((error: Error | null) => void) | undefined;
  held.chunks._destroy = (_error, callback) => {
    complete = callback;
  };
  const release = () => {
    const callback = complete;
    complete = undefined;
    callback?.(late);
  };
  const receipt = service
    .upload(identity, manifest.sha256, { manifest, child }, 12, held.chunks)
    .catch((error) => error);
  const actual = service.settled().catch((error) => error);
  try {
    await held.entered;
    await vi.advanceTimersByTimeAsync(FILE_TRANSFER_STALL_SECONDS * 1000);
    expect(await receipt).toMatchObject({ code: 'retry_later' });
    await vi.waitFor(() => {
      expect(faults.handles.every((handle) => handle.fd === -1)).toBe(true);
      expect(readdirSync(service.staging)).toEqual([]);
    });
    await expect(service.stop({ deadline: performance.now() / 1000 })).rejects.toMatchObject({
      name: 'ShutdownDeadlineExceeded',
    });
    release();
    expect(contains(await actual, late)).toBe(true);
  } finally {
    held.chunks.destroy();
    release();
    await held.closed;
  }
});

test('a staging close failure removes its created temporary and remains observable after work completes', async () => {
  const { service, staging, path } = world(),
    failure = new Error('fixture close failure');
  faults.close_error = failure;
  const error = await service
    .upload(identity, manifest.sha256, { manifest, child }, 12, Readable.from([content]))
    .catch((error) => error);
  expect(error).toBeInstanceOf(FileCleanupError);
  expect(error.cleanup_errors).toContain(failure);
  expect(readdirSync(service.staging)).toEqual([]);
  await Promise.resolve();
  expect(
    contains(
      await service.stop({ deadline: performance.now() / 1000 + 5 }).catch((error) => error),
      failure,
    ),
  ).toBe(true);
  expect(contains(await service.settled().catch((error) => error), failure)).toBe(true);
  const handoff = new Error('fixture parent handoff close failure');
  await mkdir(join(dirname(path), 'handoff'), { recursive: true });
  faults.handoff_error = handoff;
  const parent_error = await directory_descriptor(join(dirname(path), 'handoff')).catch(
    (error) => error,
  );
  expect(parent_error).toBeInstanceOf(FileCleanupError);
  expect(parent_error.cleanup_errors).toContain(handoff);
  expect(faults.handles.every((handle) => handle.fd === -1)).toBe(true);
  const source_path = join(dirname(path), 'source-close-fixture');
  await writeFile(source_path, content);
  const parent = await directory_descriptor(staging.staging),
    source_parent = await directory_descriptor(dirname(path));
  try {
    await writeFile(join(staging.staging, 'unowned'), 'untouched');
    await expect(
      copy_verified(
        { parent: source_parent, leaf: 'source-close-fixture', path: source_path },
        { parent, leaf: 'unowned', path: join(staging.staging, 'unowned') },
        manifest,
      ),
    ).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(join(staging.staging, 'unowned')).toString()).toBe('untouched');
    await unlink_at(parent, 'unowned');
  } finally {
    await parent.close();
    await source_parent.close();
  }
});

test('a message-root swap during the actual lookup cannot redefine input byte authority', async () => {
  const { service, mailbox, path } = world(),
    messages = new ConversationMessageFiles(path);
  const kept = await messages.keep('c', content, {
    media_type: 'text/plain',
    sender_message_id: 'root-swap',
  });
  await mailbox.put_child_command({
    command_id: 'scope',
    child,
    turn: { conversation_id: 'c', turn_number: 1 },
    operation: 'write_prompt',
    arguments: {
      kind: 'write_prompt',
      content: [],
      sender_content: [
        {
          stored_file_id: kept.stored_file_id,
          media_type: 'text/plain',
          file_name: 'input',
          byte_count: 12,
        },
      ],
      sender_label: 'owner',
      mode: 'queue',
    },
  });
  const outside = join(dirname(path), 'outside-message-root');
  await mkdir(join(outside, 'c'), { recursive: true });
  const foreign = join(outside, 'c', kept.stored_file_id);
  await writeFile(foreign, 'outside sentinel');
  faults.root = join(dirname(path), 'files', 'conversations');
  faults.outside = outside;
  try {
    await expect(service.input_file(identity, 'scope', kept.stored_file_id)).rejects.toBeDefined();
    expect(faults.swapped).toBe(true);
    expect(faults.outside_reads).toBe(0);
    expect(readFileSync(foreign).toString()).toBe('outside sentinel');
  } finally {
    const root = faults.root;
    faults.root = '';
    if (faults.swapped) {
      await unlink(root);
      await rename(root + '-held', root);
    }
  }
});

test('an image piece in a prompt or steer is served as a command input', async () => {
  const { service, mailbox, path } = world(),
    messages = new ConversationMessageFiles(path);
  const png = Buffer.from('\x89PNG fixture bytes');
  const kept = await messages.keep('c', png, {
    media_type: 'image/png',
    sender_message_id: 'image-input',
  });
  const image = {
    stored_file_id: kept.stored_file_id,
    media_type: 'image/png',
    file_name: 'a.png',
  };
  await mailbox.put_child_command({
    command_id: 'image-prompt',
    child,
    turn: { conversation_id: 'c', turn_number: 1 },
    operation: 'write_prompt',
    arguments: {
      kind: 'write_prompt',
      content: [image],
      sender_content: [],
      sender_label: 'owner',
      mode: 'queue',
    },
  });
  await mailbox.put_child_command({
    command_id: 'image-steer',
    child,
    turn: { conversation_id: 'c', turn_number: 1 },
    operation: 'steer',
    arguments: {
      kind: 'steer',
      content: [{ text: 'see' }],
      sender_content: [image],
      sender_label: 'owner',
    },
  });
  for (const command_id of ['image-prompt', 'image-steer']) {
    const input = await service.input_file(identity, command_id, kept.stored_file_id);
    expect([input.sha256, input.byte_count]).toEqual([
      createHash('sha256').update(png).digest('hex'),
      png.byteLength,
    ]);
    await input.close();
  }
});

test('a synced Ticket file is served once its bytes match, and leaves on removal', async () => {
  const { service, path } = world();
  const file = { ...manifest, relative_path: 'artifacts/report/a.txt' };
  const authorize = vi.fn();
  const send = (sent: typeof manifest, bytes: Uint8Array) =>
    service.save_ticket_file(
      sent.sha256,
      sent,
      bytes.byteLength,
      Readable.from([bytes]),
      authorize,
    );
  const served = join(dirname(path), 'files/tickets/ticket-1', file.relative_path);
  await send(file, content);
  expect(readFileSync(served)).toEqual(Buffer.from(content));
  // The hashing thread refuses changed bytes of the right length. The served copy stays.
  await expect(send(file, Buffer.alloc(content.byteLength, 'x'))).rejects.toMatchObject({
    code: 'validation',
    message: 'upload is short or corrupt',
  });
  expect(readFileSync(served)).toEqual(Buffer.from(content));
  await expect(
    send({ ...manifest, relative_path: 'build/app.bin' }, content),
  ).rejects.toMatchObject({
    code: 'validation',
    message: 'Only files in the artifacts and logs folders transfer',
  });
  // A Ticket's logs transfer beside its artifacts.
  const logs = { ...manifest, relative_path: 'logs/tools.md' };
  await send(logs, content);
  expect(readFileSync(join(dirname(path), 'files/tickets/ticket-1/logs/tools.md'))).toEqual(
    Buffer.from(content),
  );
  await service.remove_ticket_file(logs, authorize);
  expect(readdirSync(join(dirname(path), 'files/tickets/ticket-1')).sort()).toEqual([
    'artifacts',
    'logs',
  ]);
  authorize.mockImplementationOnce(() => {
    throw new PlannerError('agent_forbidden', 'Ticket belongs to another machine');
  });
  await expect(send({ ...file, relative_path: 'artifacts/b.txt' }, content)).rejects.toMatchObject({
    code: 'agent_forbidden',
  });
  expect(readdirSync(dirname(dirname(served)))).toEqual(['report']);
  await service.remove_ticket_file(file, authorize);
  expect(readdirSync(dirname(dirname(served)))).toEqual([]);
  await service.remove_ticket_file(file, authorize);
  expect(readdirSync(service.staging)).toEqual([]);
});

// Gap: the Ticket case above proves the served layout of a Ticket only. A Manager's paths start
// inside its artifacts folder, and only the machine of its current conversation may send them;
// between a reset and the next conversation the file waits rather than being refused for good.
test("a synced Manager file lands in the Manager's artifacts folder, only from its machine", async () => {
  const { service, path, database } = world();
  database.write((tx) => {
    tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('project','Project',0,0)");
    tx.run(
      "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) VALUES ('m_one','Manager','project','codex','gpt-6.1-sol',1,1)",
    );
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES ('manager_m_one','c')");
  });
  const owner = (machine_id: string) => () =>
    database.read((sql) => require_manager_files_machine(sql, 'm_one', machine_id));
  const file = {
    ...manifest,
    scope: 'manager' as const,
    owner_id: 'm_one',
    relative_path: 'report/a.txt',
  };
  const send = (authorize: () => void) =>
    service.save_ticket_file(
      file.sha256,
      file,
      content.byteLength,
      Readable.from([content]),
      authorize,
    );
  const artifacts = join(dirname(path), 'files/sprint-items/m_one/artifacts');
  await expect(send(owner(ORIGINAL_MAC_MACHINE_ID))).rejects.toMatchObject({
    code: 'agent_forbidden',
  });
  expect(existsSync(artifacts)).toBe(false);
  await send(owner(HOME_MACHINE_ID));
  expect(readFileSync(join(artifacts, 'report/a.txt'))).toEqual(Buffer.from(content));
  await service.remove_ticket_file(file, owner(HOME_MACHINE_ID));
  // The emptied folder goes. The artifacts folder itself stays.
  expect(readdirSync(artifacts)).toEqual([]);
  // After a reset the Manager has no conversation yet. Its machine sends the file again later.
  database.write((tx) =>
    tx.run("UPDATE agents SET conversation_id=NULL WHERE agent_key='manager_m_one'"),
  );
  await expect(send(owner(HOME_MACHINE_ID))).rejects.toMatchObject({ code: 'retry_later' });
});

// Gap: prompt authorization never proves that a question answer can fetch only its own files.
test('an answer command authorizes its attached bytes and refuses another stored file', async () => {
  const { service, mailbox, path } = world();
  const files = new ConversationMessageFiles(path);
  const kept = await files.keep('c', Buffer.from('answer proof'), { media_type: 'text/plain' });
  const other = await files.keep('c', Buffer.from('unrelated'), { media_type: 'text/plain' });
  await mailbox.put_child_command({
    command_id: 'answer-input',
    child,
    turn: { conversation_id: 'c', turn_number: 1 },
    operation: 'answer_user_input',
    arguments: {
      kind: 'answer_user_input',
      request_id: 'question',
      answers: [
        {
          question_id: 'proof',
          answers: [],
          attachments: [
            {
              stored_file_id: kept.stored_file_id,
              media_type: 'text/plain',
              file_name: 'proof.txt',
              byte_count: 12,
            },
          ],
        },
      ],
    },
  });
  const input = await service.input_file(identity, 'answer-input', kept.stored_file_id);
  expect(input.sha256).toBe(createHash('sha256').update('answer proof').digest('hex'));
  await input.close();
  await expect(
    service.input_file(identity, 'answer-input', other.stored_file_id),
  ).rejects.toMatchObject({ code: 'not_found' });
});
