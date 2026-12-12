/** Real spool rows and the real file worker. Only the two home requests are scripted. */
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { FileManifest } from '../../wire.generated.ts';
import { FilesService } from '../files.ts';
import { create_machine_output_publication } from '../runner/publication.ts';
import { OutboxStore } from '../storage/outbox.ts';
import { ExecutorHttpError } from './errors.ts';
import { MachineArtifactSync } from './artifact_sync.ts';
import type { ArtifactSyncOptions } from './artifact_sync.ts';
import { ExecutorPaths, MAX_ARTIFACT_UPLOADS } from '../configuration.ts';

const stop_options = () => ({ deadline: performance.now() / 1000 + 10 });
const clock = {
  monotonic: () => performance.now() / 1000,
  now_ns: () => BigInt(Date.now()) * 1_000_000n,
};
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const step of cleanup.splice(0).reverse()) await step();
});
async function fixture(
  transfer: Partial<ArtifactSyncOptions['transfer']> = {},
  scope: ArtifactSyncOptions['scope'] = 'ticket',
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'artifact-sync-')));
  const tickets = join(root, 'owners');
  const former = join(root, 'former-server', 'files', 'sprint-items');
  const ticket = join(scope === 'manager' ? former : tickets, scope);
  mkdirSync(join(ticket, 'artifacts'), { recursive: true });
  if (scope === 'manager')
    writeFileSync(join(root, 'manager-workspaces.json'), JSON.stringify({ m_new: scope }));
  const paths = new ExecutorPaths(root, {
    tickets,
    chief: join(root, 'chief'),
    managers: former,
  });
  if (scope === 'ticket') mkdirSync(join(ticket, 'logs'));
  const store = await OutboxStore.open(join(root, 'spool'), clock, stop_options(), () => {});
  const files = new FilesService();
  const uploads: string[] = [],
    removals: string[] = [],
    warnings: string[] = [],
    scans: string[] = [];
  const sync = new MachineArtifactSync({
    scope,
    store,
    files,
    transfer: {
      async upload_ticket_file(manifest: FileManifest) {
        uploads.push(`${manifest.relative_path} ${manifest.sha256}`);
      },
      async remove_ticket_file(manifest: FileManifest) {
        removals.push(manifest.relative_path);
      },
      ...transfer,
    },
    owners_root: scope === 'manager' ? paths.managers : paths.ticket_folders,
    home_for_owner(owner) {
      scans.push(owner);
      return scope === 'manager' ? paths.manager_home(owner) : join(paths.ticket_folders, owner);
    },
    ...(scope === 'manager'
      ? {
          owner_for_folder: (folder: string) => paths.manager_workspaces.owner_for_folder(folder),
          inventory_owner: (owner: string) =>
            paths.manager_workspaces.existing_folder(owner) ?? owner,
          former_owners_root: paths.former_manager_root,
        }
      : {}),
    now_ns: clock.now_ns,
    warn: (message) => warnings.push(message),
  });
  cleanup.push(async () => {
    await sync.stop(stop_options());
    await files.stop(stop_options());
    await store.stop(stop_options());
    rmSync(root, { recursive: true, force: true });
  });
  /** A file old enough that its timestamp alone proves it unchanged. */
  const write = (path: string, text: string, age_seconds = 60, owner: string = scope) => {
    const file = join(scope === 'manager' ? former : tickets, owner, path);
    writeFileSync(file, text);
    const at = Date.now() / 1000 - age_seconds;
    utimesSync(file, at, at);
  };
  return { root, ticket, store, sync, uploads, removals, warnings, scans, write };
}

test('each changed artifact goes once, a deleted one is removed, and other folders stay local', async () => {
  const f = await fixture();
  mkdirSync(join(f.ticket, 'artifacts/deep'));
  mkdirSync(join(f.ticket, 'build'));
  mkdirSync(join(f.root, 'foreign'));
  f.write('artifacts/a.txt', 'first');
  f.write('artifacts/deep/b.txt', 'nested');
  f.write('build/app.bin', 'a large build product');
  f.write('logs/tools.md', '- a problem');
  writeFileSync(join(f.root, 'foreign/secret'), 'outside the Ticket');
  symlinkSync(join(f.root, 'foreign'), join(f.ticket, 'artifacts/link'), 'dir');

  // A restart resumes: the start pass finds the Ticket folder without any new item.
  f.sync.start();
  await f.sync.settled();
  expect([...f.uploads].sort()).toEqual([
    `artifacts/a.txt ${sha('first')}`,
    `artifacts/deep/b.txt ${sha('nested')}`,
    `logs/tools.md ${sha('- a problem')}`,
  ]);

  f.store.note_ticket_activity('ticket');
  await f.sync.settled();
  expect(f.uploads).toHaveLength(3);

  f.write('artifacts/a.txt', 'second', 30);
  rmSync(join(f.ticket, 'artifacts/deep/b.txt'));
  f.store.note_ticket_activity('ticket');
  await f.sync.settled();
  expect(f.uploads.slice(3)).toEqual([`artifacts/a.txt ${sha('second')}`]);
  expect(f.removals).toEqual(['artifacts/deep/b.txt']);

  // A missing folder is not proof that its files were deleted.
  renameSync(join(f.ticket, 'artifacts'), join(f.ticket, 'moved'));
  f.store.note_ticket_activity('ticket');
  await f.sync.settled();
  expect(f.removals).toHaveLength(1);
  expect(f.store.home_files('ticket', 'ticket').map((row) => row.relative_path)).toEqual([
    'artifacts/a.txt',
    'logs/tools.md',
  ]);
});

test('an item is queued while an upload still runs, and a failed or refused file delays nothing', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const attempts: string[] = [];
  const f = await fixture({
    async upload_ticket_file(manifest: FileManifest) {
      attempts.push(manifest.relative_path);
      if (manifest.relative_path === 'artifacts/refused.txt')
        throw new ExecutorHttpError(403, 'agent_forbidden', 'Ticket belongs to another machine');
      if (attempts.filter((path) => path === manifest.relative_path).length === 1) {
        await held;
        throw new Error('home is offline');
      }
    },
  });
  f.write('artifacts/large.bin', 'slow bytes');
  f.write('artifacts/refused.txt', 'never accepted');
  f.sync.start();
  const publication = create_machine_output_publication(f.store);
  const add = (submission_id: string) =>
    publication.add(
      { submission_id, conversation_id: 'conversation', kind: 'backend_event', payload: {} },
      { owner: { kind: 'ticket', id: 'ticket' } },
    );
  try {
    await vi.waitFor(() =>
      expect([...attempts].sort()).toEqual(['artifacts/large.bin', 'artifacts/refused.txt']),
    );
    await add('tool_result');
    await add('turn_end');
    expect(f.store.pending().map((row) => row.submission_id)).toEqual(['tool_result', 'turn_end']);
    expect(attempts).toHaveLength(2);
  } finally {
    release();
  }
  await vi.waitFor(
    () =>
      expect(f.store.home_files('ticket', 'ticket').map((row) => row.relative_path)).toEqual([
        'artifacts/large.bin',
      ]),
    { timeout: 5000 },
  );
  await f.sync.settled();
  // One retry for the offline failure. The refusal is reported and not retried by its own pass.
  expect(attempts.filter((path) => path === 'artifacts/large.bin')).toHaveLength(2);
  expect(f.warnings.some((line) => line.includes('home is offline'))).toBe(true);
  expect(f.warnings.some((line) => line.includes('artifacts/refused.txt: HTTP 403'))).toBe(true);
});

test('Tickets share upload slots and shutdown does not start queued uploads', async () => {
  const active = new Map<string, () => void>();
  const started: string[] = [];
  const f = await fixture({
    async upload_ticket_file(manifest, _source, signal) {
      expect(signal?.aborted).toBe(false);
      const name = `${manifest.owner_id}/${manifest.relative_path}`;
      const gate = Promise.withResolvers<void>();
      started.push(name);
      active.set(name, gate.resolve);
      try {
        await gate.promise;
        signal?.throwIfAborted();
      } finally {
        active.delete(name);
      }
    },
  });
  const other = 'other';
  mkdirSync(join(f.root, 'owners', other, 'artifacts'), { recursive: true });
  mkdirSync(join(f.root, 'owners', other, 'logs'));
  for (let n = 0; n < 8; n++) f.write(`artifacts/${n}.txt`, String(n));
  f.write('artifacts/small.txt', 'other Ticket', 60, other);
  const read_versions = vi.spyOn(f.store, 'home_files');
  try {
    f.sync.request('ticket');
    await vi.waitFor(() => expect(active.size).toBe(MAX_ARTIFACT_UPLOADS));
    f.sync.request(other);
    await vi.waitFor(() => expect(read_versions).toHaveBeenCalledWith('ticket', other));
    expect(started).toHaveLength(MAX_ARTIFACT_UPLOADS);

    active.values().next().value!();
    await vi.waitFor(() => expect(active.has(`${other}/artifacts/small.txt`)).toBe(true));
    expect(active.size).toBe(MAX_ARTIFACT_UPLOADS);

    let stopped = false;
    const stopping = f.sync.stop(stop_options()).then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    for (const release of active.values()) release();
    await stopping;
    expect(active.size).toBe(0);
    expect(started).toHaveLength(MAX_ARTIFACT_UPLOADS + 1);
  } finally {
    for (const release of active.values()) release();
    read_versions.mockRestore();
  }
});

test('a later pass waits to replace or remove files while an earlier upload is active', async () => {
  const old = 'older version';
  const replacement = 'replacement version';
  const original = 'artifacts/update.txt';
  const removed = 'artifacts/remove.txt';
  const old_upload = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const operations: string[] = [];
  const f = await fixture({
    async upload_ticket_file(manifest) {
      if (manifest.relative_path === original && manifest.sha256 === sha(old)) {
        started.resolve();
        await old_upload.promise;
      }
      operations.push(manifest.relative_path + ' ' + manifest.sha256);
    },
    async remove_ticket_file(manifest) {
      operations.push(`remove ${manifest.relative_path}`);
    },
  });
  try {
    f.write(original, old);
    f.write(removed, old);
    f.sync.request('ticket');
    await started.promise;
    await vi.waitFor(() => expect(operations).toEqual([`${removed} ${sha(old)}`]));
    f.write(original, replacement, 30);
    rmSync(join(f.ticket, removed));
    f.sync.request('ticket');
    expect(f.scans).toEqual(['ticket']);
    old_upload.resolve();
    await f.sync.settled();
    expect(f.scans).toEqual(['ticket', 'ticket']);
    expect(operations).toEqual([
      `${removed} ${sha(old)}`,
      `${original} ${sha(old)}`,
      `remove ${removed}`,
      `${original} ${sha(replacement)}`,
    ]);
  } finally {
    old_upload.resolve();
  }
});

test("a Manager's artifacts use its current identity after it binds its existing home", async () => {
  const sent: string[] = [];
  const f = await fixture(
    {
      async upload_ticket_file(manifest: FileManifest) {
        sent.push(`${manifest.scope}:${manifest.owner_id} ${manifest.relative_path}`);
      },
    },
    'manager',
  );
  mkdirSync(join(f.ticket, 'artifacts/deep'));
  mkdirSync(join(f.ticket, 'logs'));
  f.write('artifacts/page.md', 'visible');
  f.write('artifacts/deep/b.txt', 'nested');
  f.write('logs/tools.md', 'private');
  f.write('CLAUDE.md', 'instructions');
  f.sync.start();
  await f.sync.settled();
  expect(sent).toEqual(['manager:m_new page.md', 'manager:m_new deep/b.txt']);

  // A Manager's activity, not a Ticket's, starts its pass.
  rmSync(join(f.ticket, 'artifacts/deep/b.txt'));
  f.store.note_ticket_activity('manager');
  await f.sync.settled();
  expect(f.removals).toEqual([]);
  f.store.note_manager_activity('m_new');
  await f.sync.settled();
  expect(f.removals).toEqual(['deep/b.txt']);
  expect(f.store.home_files('manager', 'manager').map((row) => row.relative_path)).toEqual([
    'page.md',
  ]);
  expect(f.store.home_files('ticket', 'manager')).toEqual([]);
  expect(f.store.home_files('manager', 'm_new')).toEqual([]);
});
