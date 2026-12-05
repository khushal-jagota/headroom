import { PROTOCOL_VERSION } from '../../../execution_configuration.ts';
/** Reports must prove the leased content identity without rewriting release provenance. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { parse_identity } from '../../../execution_identity.ts';
import { FileUpdateAttemptStore } from '../attempts.ts';
import type { MacUpdateTarget } from './contracts.ts';
import { MachineUpdateService } from './service.ts';

test('current accepts matching leased content across revisions and rejects unleased content claims', async () => {
  const root = mkdtempSync(join(tmpdir(), 'machine-current-'));
  const children = new ChildProcesses();
  const service = new MachineUpdateService({
    root,
    machines: () => [],
    attempts: new FileUpdateAttemptStore(join(root, 'attempt.json'), () => {}),
    provider: null,
    current_app_sha: 'a'.repeat(40),
    child_processes: children,
    signal: new AbortController().signal,
    ready_release: () => null,
    emit_change: () => {},
  });
  const target: MacUpdateTarget = {
    application_revision: 'a'.repeat(40),
    build_id: 'd'.repeat(64),
    request_id: 'candidate',
    activate: true,
    archive_path: '/api/executor/update/candidate/archive',
    archive_sha256: 'e'.repeat(64),
    archive_size: 1,
    mode: 'now',
  };
  // Target selection has separate archive coverage. This proof isolates report admission.
  vi.spyOn(service as unknown as { target(): MacUpdateTarget }, 'target').mockReturnValue(target);
  const identity = parse_identity({
    application_revision: 'b'.repeat(40),
    build_id: target.build_id,
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: 5,
    executor_incarnation: '11111111-1111-4111-8111-111111111111',
  });
  const report = {
    request_id: target.request_id,
    application_revision: target.application_revision,
    phase: 'current' as const,
    identity,
  };
  try {
    expect(service.report(report, { presence: 'present', identity }).phase).toBe('current');
    expect(identity.application_revision).toBe('b'.repeat(40));
    expect(() =>
      service.report(report, {
        presence: 'present',
        identity: { ...identity, build_id: 'f'.repeat(64) },
      }),
    ).toThrow('not the present, leased one');
    expect(() =>
      service.report(
        { ...report, identity: { ...identity, build_id: 'f'.repeat(64) } },
        { presence: 'present', identity },
      ),
    ).toThrow();
    expect(() => parse_identity({ ...identity, build_id: 'invalid' })).toThrow();
  } finally {
    children.seal();
    await children.settled();
    rmSync(root, { recursive: true, force: true });
  }
});

// Earlier report-admission coverage does not prove independent machine requests,
// restart recovery, or server-side suppression of unchanged platform downloads.
import { mkdirSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { attempt_to_dict } from '../codec.ts';
import { afterEach } from 'vitest';
import type { MachineUpdateMachine, PublishedUpdate, UpdateAttempt } from '../contracts.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../../../execution_identity.ts';
import { runtime_archive } from '../../../executor/machine/updates/testing/runtime_archive.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
function machine_fixture(platform = 'darwin') {
  const root = mkdtempSync(join(tmpdir(), 'machine-independent-'));
  const children = new ChildProcesses();
  const controller = new AbortController();
  const revision = 'b'.repeat(40);
  const archive = runtime_archive(
    revision,
    false,
    platform === 'linux'
      ? { system: 'linux', architecture: 'x86_64', role: 'executor' }
      : undefined,
  );
  const build = 'd'.repeat(64);
  const release: PublishedUpdate = {
    artifact_source: 'github-release',
    publication_run_id: 1,
    artifact_id: 1,
    proof_artifact_id: 2,
    manifest: {
      app_sha: revision,
      source_digest: 'e'.repeat(64),
      artifact_digest: 'f'.repeat(64),
      runtime_contract: null,
    },
    archive_sha256: archive.sha,
    schema_floor: 'head',
    expires_at: null,
    mac:
      platform === 'darwin'
        ? { artifact_id: 3, archive_sha256: archive.sha, archive_size: archive.bytes.length }
        : null,
    linux_executor:
      platform === 'linux'
        ? { artifact_id: 4, archive_sha256: archive.sha, archive_size: archive.bytes.length }
        : null,
    parts: {
      server: { app_sha: revision, artifact_digest: 'f'.repeat(64) },
      screens: { sha256: 'e'.repeat(64) },
      machines: {
        [platform === 'linux' ? 'linux-x86_64' : 'darwin-arm64']: {
          build_id: build,
          archive_sha256: archive.sha,
        },
      },
    },
  };
  const identity = parse_identity({
    application_revision: 'a'.repeat(40),
    build_id: build,
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: 5,
    executor_incarnation: '11111111-1111-4111-8111-111111111111',
  });
  let machines: MachineUpdateMachine[] = [
    { machine_id: ORIGINAL_MAC_MACHINE_ID, name: 'Machine', platform, present: true, identity },
  ];
  const attempts = new FileUpdateAttemptStore(join(root, 'attempt.json'), () => {});
  const context = {
    root,
    attempts,
    provider: {
      available: async () => null,
      download_artifact: vi.fn(async () => {
        throw new Error('unexpected download');
      }),
    },
    current_app_sha: revision,
    child_processes: children,
    signal: controller.signal,
    ready_release: () => release,
    emit_change: () => {},
    machines: () => machines,
    platform_for: (machine_id: string) =>
      machines.find((machine) => machine.machine_id === machine_id)?.platform ?? platform,
  };
  const service = new MachineUpdateService(context);
  cleanups.push(async () => {
    controller.abort();
    await service.settled();
    children.seal();
    await children.settled();
    rmSync(root, { recursive: true, force: true });
  });
  const attempt: UpdateAttempt = {
    attempt_id: 'attempt',
    from_sha: 'a'.repeat(40),
    to_sha: revision,
    state: 'done',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    release,
    detail: null,
    deadline_at: null,
    backup: null,
    snapshot_required: false,
    steps: {},
    mac_attempt_id: 'machine-request',
    extra: {},
  };
  return {
    root,
    context,
    service,
    release,
    identity,
    attempts,
    attempt,
    archive,
    set_machines(value: MachineUpdateMachine[]) {
      machines = value;
    },
    cache() {
      const path = join(root, platform === 'linux' ? 'linux/archives' : 'archives');
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, archive.sha + '.tar.gz'), archive.bytes);
    },
  };
}

test('equal builds and an empty machine registry skip archive download and machine target', async () => {
  const f = machine_fixture();
  await f.service.prepare(f.release);
  f.attempts.create(f.attempt);
  expect(f.service.check()).toMatchObject({ target: null, prefetch: null });
  expect(f.service.machine_states()[0]).toMatchObject({ state: 'current', changed: false });
  expect(f.service.machine_states(f.release)[0]).toMatchObject({
    attempt_id: null,
    request_id: null,
  });
  expect(() => f.service.retry_machine(ORIGINAL_MAC_MACHINE_ID, f.attempt.attempt_id)).toThrow(
    'already has the target build',
  );
  f.set_machines([]);
  await f.service.prepare(f.release);
  expect(f.context.provider.download_artifact).not.toHaveBeenCalled();
});

test('a known publication build requires a matching machine build even at the same revision', () => {
  const f = machine_fixture();
  delete f.identity.build_id;
  f.identity.application_revision = f.release.manifest.app_sha;
  expect(f.service.machine_states(f.release)[0]?.changed).toBe(true);
});

test.each(['darwin', 'linux'])(
  'a legacy %s target clears after the machine reports its revision, including after restart',
  async (platform) => {
    const f = machine_fixture(platform);
    delete f.release.parts;
    const machine_id = '33333333-3333-4333-8333-333333333333';
    f.set_machines([
      { machine_id, name: 'Machine', platform, present: true, identity: f.identity },
    ]);
    f.attempts.create(f.attempt);
    expect(f.service.machine_states()[0]).toMatchObject({ state: 'updating', changed: true });
    f.identity.application_revision = f.release.manifest.app_sha;
    const reconstructed = new MachineUpdateService(f.context);
    for (const service of [f.service, reconstructed]) {
      expect(service.machine_states()[0]).toMatchObject({
        state: 'current',
        changed: false,
        target_build_id: null,
        can_retry: false,
        detail: null,
      });
      expect(service.machine_states(f.release)[0]).toMatchObject({
        state: 'current',
        changed: false,
      });
      await service.prepare(f.release);
      expect(service.for_machine(machine_id).check()).toMatchObject({
        target: null,
        prefetch: null,
      });
    }
    f.set_machines([{ machine_id, name: 'Machine', platform, present: false, identity: null }]);
    expect(reconstructed.machine_states()[0]).toMatchObject({ state: 'waiting', changed: true });
    expect(f.context.provider.download_artifact).not.toHaveBeenCalled();
    await reconstructed.settled();
  },
);

test('retry changes only the selected machine request and survives service reconstruction', async () => {
  const f = machine_fixture();
  delete f.identity.build_id;
  const other = '22222222-2222-4222-8222-222222222222';
  f.set_machines([
    {
      machine_id: ORIGINAL_MAC_MACHINE_ID,
      name: 'One',
      platform: 'darwin',
      present: false,
      identity: f.identity,
    },
    { machine_id: other, name: 'Two', platform: 'darwin', present: false, identity: f.identity },
  ]);
  f.attempts.create(f.attempt);
  const before = f.service.machine_states();
  expect(before[1]?.request_id).toMatch(/^[A-Za-z0-9_-]+$/);
  f.service.retry_machine(other, f.attempt.attempt_id);
  const after = f.service.machine_states();
  expect(after[0]?.request_id).toBe(before[0]?.request_id);
  expect(after[1]?.request_id).not.toBe(before[1]?.request_id);
  const reconstructed = new MachineUpdateService(f.context);
  expect(reconstructed.machine_states().map((machine) => machine.request_id)).toEqual(
    after.map((machine) => machine.request_id),
  );
  // A later failed server attempt does not erase the last activated target for away machines.
  f.attempts.change(f.attempt.attempt_id, new Set(['done']), (attempt) => ({
    ...attempt,
    state: 'failed',
  }));
  expect(reconstructed.machine_states()[1]?.request_id).toBe(after[1]?.request_id);
  await reconstructed.settled();
});

test('a durable trial keeps its exact offer across replacement and releases the machine after selection', async () => {
  const f = machine_fixture();
  delete f.identity.build_id;
  f.attempts.create(f.attempt);
  f.cache();
  const first = f.service.check().target!;
  const predecessor = { presence: 'present', identity: f.identity } as const;
  const authorization = { ...first, identity: f.identity };
  const second = { ...f.attempt, attempt_id: 'next', mac_attempt_id: 'next-machine-request' };
  const other_id = '22222222-2222-4222-8222-222222222222';
  f.set_machines([
    {
      machine_id: ORIGINAL_MAC_MACHINE_ID,
      name: 'One',
      platform: 'darwin',
      present: true,
      identity: f.identity,
    },
    { machine_id: other_id, name: 'Two', platform: 'darwin', present: true, identity: f.identity },
  ]);
  expect(() => f.service.for_machine(other_id).authorize(authorization, predecessor)).toThrow();
  expect(() =>
    f.service.authorize({ ...authorization, archive_sha256: '0'.repeat(64) }, predecessor),
  ).toThrow();
  const original_remaining = f.service.authorize(authorization, predecessor);

  f.attempts.create({ ...second, state: 'preparing' });
  const restarted = new MachineUpdateService(f.context);
  expect(restarted.authorize(authorization, predecessor)).toBeLessThanOrEqual(original_remaining);
  expect(restarted.for_machine(other_id).check().target).toMatchObject({
    request_id: second.mac_attempt_id + '-' + other_id,
    activate: false,
  });
  f.attempts.change(second.attempt_id, new Set(['preparing']), (attempt) => ({
    ...attempt,
    state: 'done',
  }));
  expect(restarted.machine_states()[0]?.request_id).toBe(first.request_id);
  unlinkSync(join(f.root, 'archives', first.archive_sha256 + '.tar.gz'));
  expect(restarted.check().target).toEqual(first);

  const candidate = {
    ...f.identity,
    application_revision: first.application_revision,
    build_id: first.build_id,
    executor_incarnation: '33333333-3333-4333-8333-333333333333',
  };
  const fresh = { presence: 'present', identity: candidate } as const;
  const readiness = { ...first, phase: 'ready_to_restart', identity: candidate } as const;
  expect(() => restarted.report(readiness, null)).toThrow();
  expect(() =>
    restarted.report(readiness, { ...fresh, identity: { ...candidate, build_id: '0'.repeat(64) } }),
  ).toThrow();
  expect(() =>
    restarted.report({ ...readiness, request_id: second.mac_attempt_id }, fresh),
  ).toThrow();
  expect(() => restarted.report({ ...readiness, phase: 'current' }, fresh)).toThrow();
  expect(restarted.report(readiness, fresh).request_id).toBe(first.request_id);
  expect(restarted.check().target?.request_id).toBe(first.request_id);
  const current = { ...readiness, phase: 'current' } as const;
  expect(restarted.report(current, fresh).request_id).toBe(first.request_id);
  expect(restarted.report(current, fresh).request_id).toBe(first.request_id);
  expect(restarted.status()?.request_id).toBe(second.mac_attempt_id);
  f.cache();
  expect(restarted.check().target?.request_id).toBe(second.mac_attempt_id);
  expect(() => restarted.authorize(authorization, predecessor)).toThrow();
  await restarted.settled();
});

test.each(['reverted', 'expired'] as const)(
  'a %s trial cannot hold or restart the machine',
  async (outcome) => {
    const f = machine_fixture();
    delete f.identity.build_id;
    f.attempts.create(f.attempt);
    f.cache();
    const first = f.service.check().target!;
    const predecessor = { presence: 'present', identity: f.identity } as const;
    const authorization = { ...first, identity: f.identity };
    const remaining = f.service.authorize(authorization, predecessor);
    const now = Date.now();
    if (outcome === 'expired') {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now + remaining + 1);
      try {
        expect(f.service.check().target).toBeNull();
        expect(f.service.status()?.detail).toContain('expired');
        expect(() => f.service.authorize(authorization, predecessor)).toThrow();
      } finally {
        clock.mockRestore();
      }
    } else {
      const report = { ...first, phase: 'reverted' } as const;
      expect(() => f.service.report(report, null)).toThrow();
      expect(f.service.report(report, predecessor).phase).toBe('reverted');
      expect(f.service.report(report, predecessor).phase).toBe('reverted');
    }
    f.service.retry_machine(ORIGINAL_MAC_MACHINE_ID, f.attempt.attempt_id);
    expect(f.service.check().target?.request_id).not.toBe(first.request_id);
    await f.service.settled();
  },
);

test('Linux validates retained archive bytes after restart and finishes acknowledgment after the new lease', async () => {
  const f = machine_fixture('linux');
  delete f.identity.build_id;
  f.attempts.create(f.attempt);
  f.cache();
  // The original id's platform is Darwin in legacy root composition. Use another registered Linux machine.
  const linux_id = '33333333-3333-4333-8333-333333333333';
  f.set_machines([
    { machine_id: linux_id, name: 'Linux', platform: 'linux', present: true, identity: f.identity },
  ]);
  const linux = f.service.for_machine(linux_id);
  linux.check();
  await f.service.settled();
  const first = linux.check().target!;
  expect(first?.activate).toBe(true);
  linux.report(
    {
      request_id: first.request_id,
      application_revision: first.application_revision,
      phase: 'downloading',
      identity: f.identity,
    },
    { presence: 'present', identity: f.identity },
  );
  // Model an older home that saved the exact activated offer and progress, without a trial slot.
  unlinkSync(join(f.root, 'linux', 'machines', linux_id, 'trial.json'));
  f.attempts.create({ ...f.attempt, attempt_id: 'new-home-attempt', mac_attempt_id: 'new-offer' });
  const reconstructed = new MachineUpdateService(f.context);
  const restored = reconstructed.for_machine(linux_id);
  await reconstructed.settled();
  f.identity.build_id = first.build_id;
  f.identity.application_revision = first.application_revision;
  expect(reconstructed.machine_states()[0]?.state).toBe('updating');
  const target = restored.check().target;
  expect(target?.request_id).toBe(first.request_id);
  restored.report(
    {
      request_id: first.request_id,
      application_revision: first.application_revision,
      phase: 'ready_to_restart',
      identity: f.identity,
    },
    { presence: 'present', identity: f.identity },
  );
  restored.report(
    {
      request_id: first.request_id,
      application_revision: first.application_revision,
      phase: 'current',
      identity: f.identity,
    },
    { presence: 'present', identity: f.identity },
  );
  expect(restored.check().target).toBeNull();
  expect(reconstructed.machine_states()[0]?.state).toBe('current');
  expect(f.context.provider.download_artifact).not.toHaveBeenCalled();
  await reconstructed.settled();
});

test('machine archive failure survives restart, preserves other publication errors, and retry recovers only that target', async () => {
  const f = machine_fixture();
  delete f.identity.build_id;
  await expect(f.service.prepare(f.release)).resolves.toBeUndefined();
  expect(f.service.machine_states(f.release)[0]).toMatchObject({
    state: 'failed',
    detail: 'unexpected download',
  });
  f.attempts.create(f.attempt);
  const future = structuredClone(f.release);
  future.mac!.archive_sha256 = '9'.repeat(64);
  await f.service.prepare(future);
  const reconstructed = new MachineUpdateService(f.context);
  expect(reconstructed.machine_states()[0]).toMatchObject({
    state: 'failed',
    can_retry: true,
    detail: 'unexpected download',
  });
  expect(reconstructed.check().target).toBeNull();
  f.cache();
  reconstructed.retry_machine(ORIGINAL_MAC_MACHINE_ID, f.attempt.attempt_id);
  await reconstructed.settled();
  expect(reconstructed.check().target?.activate).toBe(true);
  expect(reconstructed.machine_states()[0]?.state).toBe('updating');
  expect(reconstructed.machine_states(future)[0]?.state).toBe('failed');
});

test('a missing platform payload is unavailable and cannot be retried as an archive failure', () => {
  const f = machine_fixture();
  f.release.mac = null;
  f.attempts.create(f.attempt);
  expect(f.service.machine_states()[0]).toMatchObject({ state: 'unavailable', can_retry: false });
  expect(() => f.service.retry_machine(ORIGINAL_MAC_MACHINE_ID, f.attempt.attempt_id)).toThrow();
});

// Main-branch signing adds a proof to the published ZIP. Qualification never fed one to the home.
import { existsSync } from 'node:fs';
import { crc32 } from 'node:zlib';
function stored_zip(entries: Record<string, Buffer | string>): Buffer {
  const files: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const data = Buffer.from(value),
      file_name = Buffer.from(name),
      checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(file_name.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt32LE(checksum, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(file_name.length, 28);
    header.writeUInt32LE(offset, 42);
    files.push(local, file_name, data);
    central.push(header, file_name);
    offset += local.length + file_name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(
    central.reduce((total, part) => total + part.length, 0),
    12,
  );
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...central, end]);
}
function published_mac(
  f: ReturnType<typeof machine_fixture>,
  proof: Record<string, unknown> = {},
  extra: Record<string, string> = {},
) {
  const bytes = stored_zip({
    'mac-runtime-publication.json': '{}',
    'panels-mac-runtime.tar.gz': f.archive.bytes,
    'signing-proof.json': JSON.stringify({
      signed_archive_sha256: f.archive.sha,
      signed_build_id: 'd'.repeat(64),
      team: 'FB99BBDJBA',
      notarization_id: 'b88f755e-27c9-4ad6-a904-a4a02ffa85e1',
      ...proof,
    }),
    ...extra,
  });
  (f.context.provider.download_artifact as ReturnType<typeof vi.fn>).mockImplementation(
    async (_id: number, destination: string) => writeFileSync(destination, bytes),
  );
}

test.each([
  ['the published signed package', {}, {}, null],
  [
    'a proof for another package',
    { signed_archive_sha256: '0'.repeat(64) },
    {},
    'The Mac signing proof does not match this publication.',
  ],
  [
    'a proof for another build',
    { signed_build_id: '0'.repeat(64) },
    {},
    'The Mac signing proof does not match this publication.',
  ],
  [
    'an unknown extra entry',
    {},
    { 'notes.txt': 'unexpected' },
    'The Mac runtime artifact is invalid.',
  ],
])('the home accepts or refuses %s', async (_name, proof, extra, detail) => {
  const f = machine_fixture();
  delete f.identity.build_id;
  published_mac(f, proof, extra);
  await f.service.prepare(f.release);
  const archive = join(f.root, 'archives', f.archive.sha + '.tar.gz');
  expect(f.service.machine_states(f.release)[0]?.detail ?? null).toBe(detail);
  expect(existsSync(archive)).toBe(detail === null);
});

test('a refusal recorded by earlier home code is prepared once more by this home', async () => {
  const f = machine_fixture();
  delete f.identity.build_id;
  f.attempts.create(f.attempt);
  // The previous release's home writes no revision. It refused the signed package.
  mkdirSync(join(f.root, 'preparation'), { recursive: true });
  writeFileSync(
    join(f.root, 'preparation', f.archive.sha + '.json'),
    JSON.stringify({
      archive_sha256: f.archive.sha,
      detail: 'The Mac runtime artifact is invalid.',
    }),
  );
  published_mac(f);
  expect(f.service.machine_states()[0]).toMatchObject({ state: 'failed', can_retry: true });
  expect(f.service.check().target).toBeNull();
  // Until it has an outcome, the old refusal stays saved, so an interrupted retry runs again.
  expect(f.service.machine_states()[0]?.state).toBe('failed');
  expect(f.service.check().target).toBeNull();
  await f.service.settled();
  expect(f.service.check().target?.activate).toBe(true);
  expect(f.context.provider.download_artifact).toHaveBeenCalledTimes(1);
});

// Every preparation path keeps the prepared archive, the one in use and the one an update installs.
test.each(['darwin', 'linux'])(
  'preparing a %s archive removes every other archive except the one in use',
  async (platform) => {
    const f = machine_fixture(platform);
    delete f.identity.build_id;
    f.cache();
    const owner = platform === 'linux' ? join(f.root, 'linux') : f.root;
    const archives = join(owner, 'archives');
    const in_use = '1'.repeat(64),
      installing = '3'.repeat(64);
    const artifact = (archive_sha256: string) => ({
      artifact_id: 5,
      archive_sha256,
      archive_size: 1,
    });
    const with_archive = (archive_sha256: string) => ({
      ...f.release,
      ...(platform === 'linux'
        ? { linux_executor: artifact(archive_sha256) }
        : { mac: artifact(archive_sha256) }),
    });
    writeFileSync(
      join(owner, 'applied.json'),
      JSON.stringify(attempt_to_dict({ ...f.attempt, release: with_archive(in_use) })),
    );
    // An update in progress installs a release that is neither prepared now nor in use yet.
    f.attempts.create({ ...f.attempt, state: 'installing', release: with_archive(installing) });
    for (const name of [in_use, installing, '2'.repeat(64)])
      writeFileSync(join(archives, name + '.tar.gz'), 'older');
    mkdirSync(join(archives, '.download-partial'));
    await f.service.prepare(f.release);
    expect(f.service.machine_states(f.release)[0]?.detail).toBeNull();
    expect(readdirSync(archives).sort()).toEqual(
      [
        '.download-partial',
        in_use + '.tar.gz',
        installing + '.tar.gz',
        f.archive.sha + '.tar.gz',
      ].sort(),
    );
  },
);
