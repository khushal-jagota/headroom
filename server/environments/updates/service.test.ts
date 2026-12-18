/** The offer and the press use current interruption without replacing a failed machine target. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { ConversationSystem } from '../../conversation/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { FileUpdateAttemptStore } from './attempts.ts';
import type { MachineUpdateState, PublishedUpdate } from './contracts.ts';
import { GitHubUpdateProvider } from './provider.ts';
import { UpdateService } from './service.ts';
import { press_deadline_seconds } from './logic/install_deadline.ts';
import { attempt_body } from './routes.ts';
import { WriteAdmission } from '../write_admission.ts';

test('a newer offer retains machine failure and recomputes interruption at the press', async () => {
  const root = mkdtempSync(join(tmpdir(), 'update-impact-'));
  const machine: MachineUpdateState = {
    attempt_id: 'retained-machine-attempt',
    machine_id: '11111111-1111-4111-8111-111111111111',
    name: 'Linux',
    platform: 'linux',
    present: false,
    build_id: 'a'.repeat(64),
    target_build_id: 'b'.repeat(64),
    changed: true,
    state: 'failed',
    request_id: 'old-machine-request',
    detail: 'Failed',
    can_retry: true,
  };
  const release: PublishedUpdate = {
    artifact_source: 'github-release',
    publication_run_id: 1,
    artifact_id: 1,
    proof_artifact_id: 2,
    manifest: {
      app_sha: 'b'.repeat(40),
      source_digest: 'c'.repeat(64),
      artifact_digest: 'd'.repeat(64),
      runtime_contract: null,
    },
    archive_sha256: 'e'.repeat(64),
    schema_floor: '',
    expires_at: null,
    mac: null,
  };
  const interrupted = vi.fn().mockReturnValue(['First agent']);
  const attempts = new FileUpdateAttemptStore(join(root, 'attempt.json'), () => {});
  let now = 10_000;
  const provider = new GitHubUpdateProvider('owner/repo', null);
  const available = vi
    .spyOn(provider, 'available')
    .mockRejectedValueOnce(new Error('catalog unavailable'))
    .mockResolvedValue(null);
  const admission = new WriteAdmission(join(root, 'barrier'));
  const service = new UpdateService({
    write_admission: admission,
    provider,
    now: () => now,
    attempts,
    runtime: {
      database: {} as Database,
      conversation: () =>
        ({
          write_admission: admission,
          workspace_activity: () => 'busy',
          update_interrupted_work: interrupted,
        }) as unknown as ConversationSystem,
      assert_database_owned: () => {},
    },
    changes: { emit: () => {} },
    current_root: root,
    database: join(root, 'db'),
    backup_directory: root,
    current_app_sha: 'a'.repeat(40),
    health_url: '',
    service_unit: '',
    staging: { stage: async () => root },
    installer: {
      node_schema_steps_pending: () => false,
      stage_snapshot: async () => join(root, '.backup-staged-unused'),
      prepare: () => [],
      launch: async () => {},
    },
    machine_updates: {
      machine_states: (offer) => [
        {
          ...machine,
          attempt_id: offer ? null : machine.attempt_id,
          request_id: offer ? null : machine.request_id,
          state: offer ? 'available' : 'failed',
          can_retry: !offer,
        },
      ],
      retry_machine: () => {},
      prepare: async () => {},
    },
  });
  vi.spyOn(service as unknown as { launch(): void }, 'launch').mockImplementation(() => {});
  try {
    service.start();
    // Distinct gap: terminal attempt state alone does not prove admission reopened.
    expect(service.status()).toMatchObject({ writes_admitted: true, write_pause_reason: null });
    admission.close('update', 'sends_closed');
    expect(service.status()).toMatchObject({
      writes_admitted: false,
      write_pause_reason: 'update',
    });
    admission.reopen('update');
    admission.close('move', 'sealed', 'move');
    expect(service.status()).toMatchObject({ writes_admitted: false, write_pause_reason: 'move' });
    admission.reopen('move', 'move');
    expect(service.status()).toMatchObject({ writes_admitted: true, write_pause_reason: null });
    expect(service.status()).toMatchObject({
      state: 'not_checked',
      allowed_actions: [],
    });
    await expect(service.prefetch()).rejects.toThrow('catalog unavailable');
    expect(service.status().state).toBe('check_unavailable');
    now += 899;
    service.status();
    await Promise.resolve();
    expect(available).toHaveBeenCalledTimes(1);
    now += 1;
    service.status();
    await Promise.resolve();
    expect(available).toHaveBeenCalledTimes(2);
    await service.prefetch();
    expect(service.status().state).toBe('up_to_date');
    vi.spyOn(service, 'ready_release').mockReturnValue(release);
    const offered = service.status();
    expect(offered).toMatchObject({
      state: 'available',
      allowed_actions: ['update'],
    });
    expect(offered.machines[0]).toMatchObject({
      state: 'failed',
      can_retry: true,
      request_id: 'old-machine-request',
    });
    expect(offered.available_machines[0]?.state).toBe('available');
    expect(offered.interruption.agents).toEqual(['First agent']);
    expect(interrupted).toHaveBeenLastCalledWith([HOME_MACHINE_ID, machine.machine_id]);
    interrupted.mockReturnValue(['Agent that started after the offer']);
    const iphone = {
      kind: 'ios' as const,
      device_id: 'owner-iphone',
      version: '0.0.3816',
      build: 9,
    };
    const pressed = service.install(release.manifest.app_sha, iphone);
    // Risk: a page that loses the server while it prepares said "Can't reach Panels".
    // It shows Updating only while the status carries a deadline, so the press sets one.
    expect(Date.parse(pressed.deadline_at!)).toBe((now + press_deadline_seconds(0)) * 1000);
    expect(attempt_body(pressed).interruption).toEqual({
      stops_agents: true,
      agents: ['Agent that started after the offer'],
      machine_ids: [HOME_MACHINE_ID, machine.machine_id],
    });
    // Risk: the take-over names the wrong step or counts from the wrong time. The step comes
    // from the record each part of the update already writes.
    expect(attempt_body(pressed)).toMatchObject({ started_at: pressed.created_at, step: 'backup' });
    const installing = { ...pressed, state: 'installing' as const };
    expect(attempt_body(installing).step).toBe('pausing');
    const stopped = {
      ...installing,
      steps: { ...pressed.steps, service_stopped: pressed.created_at },
    };
    expect(attempt_body(stopped).step).toBe('restarting');
    expect(attempt_body({ ...stopped, state: 'done' }).step).toBeNull();
    // Risk: a Mac app cannot act on a press from another device. The receipt carries the
    // confirmation, with the selected machine and its own expiry, past the server deadline.
    expect(attempt_body(pressed).confirmation).toEqual({
      client: { kind: 'ios', device_id: 'owner-iphone', version: '0.0.3816' },
      mac: true,
      expires_at: new Date((now + 24 * 60 * 60) * 1000).toISOString().replace('.000Z', '+00:00'),
      machines: [{ machine_id: machine.machine_id, target_build_id: machine.target_build_id }],
      minimum_bridge_version: null,
    });
    const browser = { kind: 'browser' as const, device_id: 'owner-browser', version: 'web' };
    expect(attempt_body(service.install(release.manifest.app_sha, browser))).toMatchObject({
      attempt_id: pressed.attempt_id,
      confirmation: { client: { kind: 'ios', device_id: 'owner-iphone' } },
    });
    expect(attempt_body({ ...pressed, extra: {} }).confirmation).toBeNull();
    attempts.change(pressed.attempt_id, new Set(['preparing']), (current) => ({
      ...current,
      state: 'failed',
    }));
    admission.reopen('update');
    const retried = service.retry(pressed.attempt_id, browser);
    expect(retried.attempt_id).not.toBe(pressed.attempt_id);
    expect(attempt_body(retried).confirmation?.client).toEqual({
      kind: 'browser',
      device_id: 'owner-browser',
      version: 'web',
    });
    // Risk: a rollback runs an earlier release, whose record reader requires these fields.
    expect(JSON.parse(readFileSync(join(root, 'attempt.json'), 'utf8'))).toMatchObject({
      mode: 'now',
      confirm_activity: true,
    });
  } finally {
    await service.stop({ deadline: performance.now() + 30_000 });
    rmSync(root, { recursive: true, force: true });
  }
});
