/** Scripted update responses exercise activation and the two admission gates. */
import { createHash } from 'node:crypto';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { PROTOCOL_VERSION } from '../../../execution_configuration.ts';
import { Deferred } from '../../../core/deferred.ts';
import type { ExecutorIdentity } from '../../../execution_identity.ts';
import { decode_bounded } from '../../protocol.ts';
import type { MacUpdateCheck, MacUpdateTarget } from '../../wire.generated.ts';
import { ExecutorPaths } from '../configuration.ts';
import { FilesService } from '../files.ts';
import { atomic_record } from '../runtime/records.ts';
import { HttpSessions } from '../transport/sessions.ts';
import { CONNECTORS } from '../transport/http.ts';
import type { HttpRequest, ReplyReader } from '../transport/contracts.ts';
import { MachineUpdateController } from './controller.ts';
import { runtime_archive } from './testing/runtime_archive.ts';
import { EXECUTOR_HANDOVER_CLOSE_PATH } from '../../configuration.ts';
import { LINUX_EXECUTOR } from '../../../environments/release/contracts.ts';
import type { RuntimeTarget } from '../../../environments/release/contracts.ts';

vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  platform: vi.fn(() => 'darwin'),
}));

vi.mock('node:timers/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:timers/promises')>();
  return { ...original, setTimeout: vi.fn(original.setTimeout) };
});

const roots: string[] = [],
  controllers: MachineUpdateController[] = [],
  workers: FilesService[] = [];
function fixture(replay = false, trial = false, runtime_target?: RuntimeTarget) {
  vi.mocked(platform).mockReturnValue(runtime_target?.system ?? 'darwin');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mac-update-')));
  roots.push(root);
  const files = new FilesService();
  workers.push(files);
  const identity: ExecutorIdentity = {
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: 5,
    application_revision: 'b'.repeat(40),
    executor_incarnation: '11111111-1111-1111-1111-111111111111',
    connection_generation: 7,
  };
  const archive = runtime_archive('a'.repeat(40), false, runtime_target);
  const phases: string[] = [];
  const details: (string | null)[] = [];
  let exit!: () => void;
  const exit_requested = new Promise<void>((resolve) => {
    exit = resolve;
  });
  const download_paths: string[] = [];
  let credential = 'a'.repeat(43);
  const authentication_trace: [string, string][] = [];
  const closes: string[] = [];
  const close_errors: Error[] = [];
  const download_errors: Error[] = [];
  const authorizations: unknown[] = [];
  const authorization_errors: Error[] = [];
  let authorization_status = 200;
  let close_status = 200;
  let close_hold: Promise<void> | undefined;
  let download_hold: Promise<void> | undefined;
  class Peer extends HttpSessions {
    constructor() {
      super('https://fixture.invalid', CONNECTORS);
    }
    override async request<T>(
      input: HttpRequest,
      headers: Readonly<Record<string, string>>,
      consume: ReplyReader<T>,
    ): Promise<T> {
      expect(headers).toEqual({
        'X-Panels-Executor-ID': 'scripted-mac',
        'X-Panels-Executor-Credential': credential,
        'X-Panels-Executor-Platform': process.platform,
      });
      authentication_trace.push([input.method, credential]);
      credential = 'c'.repeat(43);
      let body: Buffer;
      if (input.path === EXECUTOR_HANDOVER_CLOSE_PATH) {
        closes.push(credential);
        const error = close_errors.shift();
        if (error) throw error;
        await close_hold;
        body = Buffer.from('{"closed":true}');
      } else if (input.path === '/api/executor/update/authorize') {
        authorizations.push(decode_bounded(input.body as Uint8Array, 'MacUpdateAuthorization'));
        const error = authorization_errors.shift();
        if (error) throw error;
        body = Buffer.from('{"remaining_ms":120000}');
      } else if (input.method === 'POST') {
        expect(input.path).toBe('/api/executor/update');
        const report = decode_bounded(input.body as Uint8Array, 'MacUpdateReport');
        phases.push(report.phase);
        details.push(report.detail ?? null);
        body = Buffer.from(JSON.stringify({ confirmed: report.phase === 'current' }));
      } else {
        download_paths.push(input.path);
        const error = download_errors.shift();
        if (error) throw error;
        if (download_hold)
          await Promise.race([
            download_hold,
            new Promise<never>((_resolve, reject) =>
              input.signal!.addEventListener('abort', () => reject(input.signal!.reason)),
            ),
          ]);
        body = archive.bytes;
      }
      const response = new IncomingMessage(new Socket());
      response.statusCode =
        input.path === EXECUTOR_HANDOVER_CLOSE_PATH
          ? close_status
          : input.path === '/api/executor/update/authorize'
            ? authorization_status
            : 200;
      response.complete = true;
      response.push(body);
      response.push(null);
      try {
        return await consume(response);
      } finally {
        response.destroy();
      }
    }
  }
  const runner = {
    get planned_update_replay() {
      return replay;
    },
    finish_planned_replay: vi.fn(() => {
      replay = false;
    }),
    resume_after_cancelled_update: vi.fn(),
  };
  const on_failure = vi.fn();
  const runtime = {
    child: true,
    ready_path: trial ? join(root, 'updates', 'ready.json') : null,
    handoff_path: trial ? join(root, 'updates', 'handoff.json') : null,
  };
  const controller = new MachineUpdateController({
    paths: new ExecutorPaths(root),
    files,
    runner,
    presence: { identity, leased: () => true },
    outbox: { pending_count: () => 1 },
    authentication_headers: () => ({
      'X-Panels-Executor-ID': 'scripted-mac',
      'X-Panels-Executor-Credential': credential,
      'X-Panels-Executor-Platform': process.platform,
    }),
    runtime,
    session_factory: () => new Peer(),
    request_exit: exit,
    on_failure,
  });
  controllers.push(controller);
  const target: MacUpdateTarget = {
    request_id: 'offered',
    application_revision: 'a'.repeat(40),
    archive_sha256: archive.sha,
    archive_size: archive.bytes.length,
    archive_path: '/api/executor/update/offered/archive',
    mode: 'idle',
    activate: false,
  };
  const check = (value: MacUpdateTarget | null): MacUpdateCheck => ({
    schema_version: 1,
    prefetch: null,
    target: value,
  });
  return {
    root,
    controller,
    files,
    runner,
    identity,
    runtime,
    target,
    check,
    phases,
    details,
    on_failure,
    authorizations,
    authorization_errors,
    refuse_authorization() {
      authorization_status = 409;
    },
    allow_authorization() {
      authorization_status = 200;
    },
    exit_requested,
    downloads: () => download_paths.length,
    download_paths,
    download_errors,
    authentication_trace,
    closes,
    close_errors,
    hold_download(hold: Promise<void> | undefined) {
      download_hold = hold;
    },
    close_response(status: number, hold?: Promise<void>) {
      close_status = status;
      close_hold = hold;
    },
    authenticate: () => {
      credential = 'b'.repeat(43);
    },
  };
}
afterEach(async () => {
  for (const controller of controllers.splice(0)) {
    await controller.stop({ deadline: performance.now() / 1000 + 10 });
    await controller.settled();
  }
  for (const files of workers.splice(0)) {
    await files.stop({ deadline: performance.now() / 1000 + 10 });
    await files.settled();
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  const original =
    await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises');
  vi.mocked(sleep).mockReset().mockImplementation(original.setTimeout);
});
test('prefetch supplies an offered activation and records handoff before exit', async () => {
  const f = fixture();
  f.authenticate();
  f.controller.start();
  const prefetch_path = `/api/executor/update/prefetch/${f.target.archive_sha256}`;
  f.controller.offer({
    ...f.check(f.target),
    prefetch: {
      application_revision: f.target.application_revision,
      archive_sha256: f.target.archive_sha256,
      archive_size: f.target.archive_size,
      archive_path: prefetch_path,
    },
  });
  await vi.waitFor(() => expect(f.download_paths).toEqual([prefetch_path]));
  expect(f.phases).toEqual([]);
  expect(f.closes).toHaveLength(1);
  f.controller.offer(f.check({ ...f.target, activate: true }));
  await f.exit_requested;
  expect(f.download_paths).toEqual([prefetch_path]);
  expect(f.authentication_trace[0]![1]).toBe('b'.repeat(43));
  expect(f.authentication_trace.slice(1).every((entry) => entry[1] === 'c'.repeat(43))).toBe(true);
  expect(f.phases).toEqual(['downloading']);
  expect(existsSync(join(f.root, 'updates', 'prefetch.tar.gz'))).toBe(false);
  const pending = JSON.parse(readFileSync(join(f.root, 'updates', 'pending.json'), 'utf8'));
  expect(pending).toMatchObject({
    request_id: 'offered',
    previous_runtime_path: null,
    executor_incarnation: f.identity.executor_incarnation,
    connection_generation: 7,
  });
  expect(readFileSync(join(pending.runtime_path, 'node/bin/node'), 'utf8')).toBe(
    'synthetic executable',
  );
  const handoff = JSON.parse(readFileSync(join(f.root, 'updates', 'handoff.json'), 'utf8'));
  expect(handoff).toEqual({
    executor_incarnation: expect.stringMatching(/^[0-9a-f-]{36}$/),
    connection_generation: 0,
    replay_pending: true,
  });
  expect(handoff.executor_incarnation).not.toBe(f.identity.executor_incarnation);
  let settled = false;
  const actual = f.controller.settled().then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  await f.controller.stop({ deadline: performance.now() / 1000 + 10 });
  await actual;
  expect(f.on_failure).not.toHaveBeenCalled();
});
test('a returning machine retries an interrupted archive with the same request', async () => {
  const f = fixture();
  const check = f.check({ ...f.target, activate: true });
  f.download_errors.push(Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }));
  const clock = vi.spyOn(Date, 'now');
  try {
    const now = Date.now();
    clock.mockReturnValue(now);
    await f.controller.apply(check);
    expect(f.phases).toEqual(['downloading', 'waiting']);
    await f.controller.apply(check);
    expect(f.downloads()).toBe(1);
    clock.mockReturnValue(now + 5000);
    await f.controller.apply(check);
    expect(f.downloads()).toBe(2);
    expect(existsSync(join(f.root, 'updates', 'pending.json'))).toBe(true);
  } finally {
    clock.mockRestore();
  }
});
test('a corrupt archive stays refused across repeated offers', async () => {
  const f = fixture();
  const check = f.check({ ...f.target, archive_sha256: '0'.repeat(64), activate: true });
  await f.controller.apply(check);
  await f.controller.apply(check);
  expect(f.downloads()).toBe(1);
  expect(f.phases).toEqual(['downloading', 'failed', 'failed']);
  expect(existsSync(join(f.root, 'updates', 'pending.json'))).toBe(false);
});
test('trial admission waits for supervisor selection, and an inactive target stops nothing', async () => {
  const f = fixture(true, true);
  await atomic_record(f.files, f.runtime.handoff_path!, {
    executor_incarnation: f.identity.executor_incarnation,
    connection_generation: 7,
    replay_pending: true,
  });
  await atomic_record(f.files, join(f.root, 'updates', 'selection.json'), {
    request_id: 'current',
    application_revision: f.identity.application_revision,
  });
  const current = {
    ...f.target,
    request_id: 'current',
    activate: true,
    application_revision: f.identity.application_revision,
  };
  await atomic_record(f.files, join(f.root, 'updates', 'pending.json'), current);
  await f.controller.apply(f.check({ ...current, request_id: 'same-build-other-request' }));
  expect(existsSync(f.runtime.ready_path!)).toBe(false);
  await f.controller.apply(f.check(current));
  expect(f.phases).toEqual(['ready_to_restart']);
  expect(await f.controller.kept_by_supervisor()).toBe(false);
  expect(f.runner.finish_planned_replay).not.toHaveBeenCalled();
  expect(JSON.parse(readFileSync(f.runtime.ready_path!, 'utf8')).request_id).toBe('current');
  await f.files.remove_runtime_record(join(f.root, 'updates', 'pending.json'));
  await atomic_record(f.files, join(f.root, 'updates', 'selection.json'), {
    request_id: 'current',
    application_revision: 'a'.repeat(40),
  });
  await f.controller.apply(f.check(current));
  expect(f.runner.finish_planned_replay).not.toHaveBeenCalled();
  expect(await f.controller.kept_by_supervisor()).toBe(false);
  await atomic_record(f.files, join(f.root, 'updates', 'selection.json'), {
    request_id: 'other',
    application_revision: f.identity.application_revision,
  });
  expect(await f.controller.kept_by_supervisor()).toBe(false);
  await atomic_record(f.files, join(f.root, 'updates', 'selection.json'), {
    request_id: 'current',
    application_revision: f.identity.application_revision,
  });
  const key = createHash('sha256').update(current.request_id).digest('hex');
  await atomic_record(f.files, join(f.root, 'updates/launcher-receipts', key + '.json'), {
    ready: true,
    signing_requirement_changed: true,
  });
  await f.controller.apply(f.check(current));
  expect(f.details.at(-1)).toContain('Files and Folders');
  expect(await f.controller.kept_by_supervisor()).toBe(true);
  await f.controller.apply(f.check({ ...current, request_id: 'same-revision-new-request' }));
  expect(JSON.parse(readFileSync(f.runtime.ready_path!, 'utf8')).request_id).toBe('current');
  expect(JSON.parse(readFileSync(join(f.root, 'updates', 'selection.json'), 'utf8'))).toEqual({
    request_id: 'current',
    application_revision: f.identity.application_revision,
  });
  await atomic_record(f.files, join(f.root, 'updates', 'pending.json'), {
    request_id: 'later-attempt',
  });
  expect(await f.controller.kept_by_supervisor()).toBe(true);
  await f.controller.close_handover_once_kept();
  expect(f.closes).toHaveLength(1);
  await f.files.remove_runtime_record(join(f.root, 'updates', 'pending.json'));
  expect(f.runner.finish_planned_replay).toHaveBeenCalledTimes(1);
  expect(JSON.parse(readFileSync(f.runtime.handoff_path!, 'utf8')).replay_pending).toBe(false);
  await f.controller.apply(f.check(f.target));
  await f.controller.apply(f.check(null));
  expect(f.runner.resume_after_cancelled_update).toHaveBeenCalledTimes(1);
  expect(f.phases).toEqual(['ready_to_restart', 'current', 'current']);
  expect(f.downloads()).toBe(0);
});
test('a capable home must acknowledge the verified trial before the executor records an exit', async () => {
  const f = fixture();
  const offer = { ...f.check({ ...f.target, activate: true }), trial_authorization: true };
  const pending = join(f.root, 'updates', 'pending.json');
  f.refuse_authorization();
  await f.controller.apply(offer);
  expect(existsSync(pending)).toBe(false);
  expect(existsSync(join(f.root, 'updates', 'handoff.json'))).toBe(false);

  f.allow_authorization();
  f.authorization_errors.push(new Error('authorization response lost'));
  await expect(f.controller.apply(offer)).rejects.toThrow('authorization response lost');
  expect(existsSync(pending)).toBe(false);
  await f.controller.apply(offer);
  await f.exit_requested;
  const authorization = {
    request_id: f.target.request_id,
    application_revision: f.target.application_revision,
    archive_sha256: f.target.archive_sha256,
    identity: { ...f.identity, supports_work_moves: false },
  };
  expect(f.authorizations).toEqual([authorization, authorization, authorization]);
  expect(f.downloads()).toBe(1);
  expect(JSON.parse(readFileSync(pending, 'utf8'))).toMatchObject({
    request_id: f.target.request_id,
    archive_sha256: f.target.archive_sha256,
  });
});

test('a newer target replaces a download in progress', async () => {
  const f = fixture();
  const held = new Deferred<void>();
  f.hold_download(held.promise);
  f.controller.start();
  f.controller.offer(f.check({ ...f.target, activate: true }));
  await vi.waitFor(() => expect(f.downloads()).toBe(1));
  f.hold_download(undefined);
  const newer = '/api/executor/update/newer/archive';
  f.controller.offer(
    f.check({ ...f.target, request_id: 'newer', archive_path: newer, activate: true }),
  );
  await f.exit_requested;
  held.resolve();
  expect(f.download_paths).toEqual([f.target.archive_path, newer]);
  expect(f.authorizations).toEqual([]);
  expect(JSON.parse(readFileSync(join(f.root, 'updates', 'pending.json'), 'utf8')).request_id).toBe(
    'newer',
  );
  expect(existsSync(join(f.root, 'updates', 'failure.json'))).toBe(false);
  expect(f.on_failure).not.toHaveBeenCalled();
});

test('handover retries back off, then shutdown joins its admitted close without ending the host', async () => {
  const f = fixture();
  expect(await f.controller.kept_by_supervisor()).toBe(true);
  f.close_response(503);
  f.close_errors.push(
    Object.assign(new Error('scripted HTTP parser failure'), { code: 'HPE_INVALID_HEADER_TOKEN' }),
    Object.assign(new Error('scripted response close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }),
  );
  const waits: { milliseconds: number; release: Deferred<void> }[] = [];
  vi.mocked(sleep).mockImplementation(async <T>(milliseconds?: number, value?: T) => {
    const release = new Deferred<void>();
    waits.push({ milliseconds: milliseconds!, release });
    await release.promise;
    return value as T;
  });
  const held = new Deferred<void>();
  try {
    const closing = f.controller.close_handover_once_kept();
    for (const expected of [2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
      await vi.waitFor(() => expect(waits.at(-1)?.milliseconds).toBe(expected));
      const previous = waits.length;
      if (expected === 60000 && previous === 7) break;
      waits.at(-1)!.release.resolve();
      await vi.waitFor(() => expect(waits.length).toBeGreaterThan(previous));
    }
    f.close_response(200, held.promise);
    waits.at(-1)!.release.resolve();
    await vi.waitFor(() => expect(f.closes).toHaveLength(8));
    let stopped = false;
    const shutdown = f.controller.stop({ deadline: performance.now() / 1000 + 10 }).then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    held.resolve();
    await closing;
    await shutdown;
    expect(f.on_failure).not.toHaveBeenCalled();
  } finally {
    held.resolve();
    for (const wait of waits) wait.release.resolve();
  }
});

test('Linux activation passes the executor target through extraction and retained reuse', async () => {
  const f = fixture(false, false, LINUX_EXECUTOR);
  const revision = vi.spyOn(f.files, 'read_runtime_revision');
  const extraction = vi.spyOn(f.files, 'extract_runtime');
  await f.controller.apply(f.check({ ...f.target, activate: true }));
  const pending = JSON.parse(readFileSync(join(f.root, 'updates/pending.json'), 'utf8'));
  expect(extraction).toHaveBeenCalledWith(
    join(f.root, 'updates/download.tar.gz'),
    join(f.root, 'updates/releases'),
    f.target.archive_sha256,
    f.target.archive_size,
    f.target.application_revision,
    LINUX_EXECUTOR,
  );
  expect(existsSync(join(pending.runtime_path, 'node/bin/node'))).toBe(false);
  expect(readFileSync(join(pending.runtime_path, 'bin/panels'), 'utf8')).toBe('#!/bin/sh\n');
  await f.controller.apply(f.check({ ...f.target, activate: true }));
  expect(revision).toHaveBeenLastCalledWith(
    pending.runtime_path,
    f.target.application_revision,
    LINUX_EXECUTOR,
  );
  expect(extraction).toHaveBeenCalledTimes(1);
  expect(f.downloads()).toBe(1);
  expect(f.on_failure).not.toHaveBeenCalled();
});

// Existing revision-only cases do not prove that release metadata cannot stop agents.
test('equal content identities across release revisions confirm without prefetch or restart', async () => {
  const f = fixture();
  f.identity.build_id = 'd'.repeat(64);
  const target = { ...f.target, build_id: f.identity.build_id, activate: true };
  await f.controller.apply({
    ...f.check(target),
    prefetch: {
      application_revision: target.application_revision,
      build_id: target.build_id,
      archive_sha256: target.archive_sha256,
      archive_size: target.archive_size,
      archive_path: `/api/executor/update/prefetch/${target.archive_sha256}`,
    },
  });
  expect(f.phases).toEqual(['current']);
  expect(f.downloads()).toBe(0);
  expect(f.identity.application_revision).not.toBe(target.application_revision);
  await f.controller.apply(
    f.check({
      ...target,
      request_id: 'changed-content',
      application_revision: f.identity.application_revision,
      build_id: 'f'.repeat(64),
      activate: false,
    }),
  );
  expect(f.phases).toEqual(['current']);
});

test('a target content identity cannot match a machine that only reports the same revision', async () => {
  const f = fixture();
  await f.controller.apply(
    f.check({
      ...f.target,
      application_revision: f.identity.application_revision,
      build_id: 'd'.repeat(64),
      activate: false,
    }),
  );
  expect(f.phases).toEqual([]);
});
