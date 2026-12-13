import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { expect, test } from 'vitest';
import { createApp } from '../app.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { RealClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { application_schema_seed } from '../core/database/admission.ts';
import {
  applySchemaSteps,
  createDatabase,
  createDatabaseFromSeed,
} from '../core/database/index.ts';
import { PYTHON_BASELINE_SEED } from '../core/database/schema_steps/baseline.ts';
import { SCHEMA_STEPS } from '../core/database/schema_steps/contracts.ts';
import { MANAGER_IDS_REVISION } from '../core/database/schema_steps/ts_20261218_manager_ids.ts';
import { seed_home_machine_row } from '../environments/bootstrap.ts';
import { attempt_path } from '../environments/updates/attempts.ts';
import { move_manager_folders } from '../environments/updates/manager_folders.ts';
import { PROTOCOL_VERSION } from '../execution_configuration.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { routes as file_routes } from '../files/routes.ts';
import { routes as machine_routes } from '../machines/routes.ts';
import { write_credential } from './credential_file.ts';
import { verified_version } from './files.ts';
import { FilesService } from './machine/files.ts';
import { MachineFileTransport } from './machine/transport/files.ts';
import { MachineHttpClient } from './machine/transport/http.ts';
import { read_bounded } from './machine/transport/sessions.ts';
import { HomeExecutorRegistry } from './registry.ts';

const old_id = 'si_artifacts';
const current_id = 'm_artifacts';
const owner_login = 'artifact-proof@example.invalid';
const report = 'nested/report.txt';

async function migrated_home(root: string) {
  const path = join(root, 'panels.db');
  const before = SCHEMA_STEPS.slice(
    0,
    SCHEMA_STEPS.findIndex((step) => step.revision === MANAGER_IDS_REVISION),
  );
  createDatabaseFromSeed(path, PYTHON_BASELINE_SEED, () => {}).close();
  applySchemaSteps(path, before, {
    head_revision: before.at(-1)!.revision,
    expected_statements: null,
    refuse_pending: false,
    baseline: PYTHON_BASELINE_SEED,
  });
  const old = new BetterSqlite3(path);
  try {
    old.exec(`
      INSERT INTO projects(id,name,created_at,updated_at) VALUES('project','Project',1,1);
      INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at)
        VALUES ('${old_id}','Reports','project','codex','gpt-6.1-sol',1,1);
    `);
  } finally {
    old.close();
  }
  const artifacts = join(root, 'files/sprint-items', old_id, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  await writeFile(join(artifacts, 'saved.txt'), 'before cutover');
  const attempt = 'manager-artifacts';
  await mkdir(join(root, 'update-installer-' + attempt));
  await writeFile(join(root, 'update-barrier.json'), attempt);
  await writeFile(
    attempt_path(root),
    JSON.stringify({ attempt_id: attempt, state: 'installing', backup: 'fixture' }),
  );
  applySchemaSteps(path, SCHEMA_STEPS, {
    head_revision: application_schema_seed.alembicRevision,
    expected_statements: application_schema_seed.statements,
    refuse_pending: false,
    baseline: PYTHON_BASELINE_SEED,
  });
  move_manager_folders(path, true);
  await rm(join(root, 'update-barrier.json'));
  await rm(attempt_path(root));
  return path;
}

async function loopback_certificate(root: string) {
  const key = join(root, 'tls.key');
  const cert = join(root, 'tls.crt');
  const config = join(root, 'tls.cnf');
  await writeFile(
    config,
    '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=leaf\n[dn]\nCN=127.0.0.1\n[leaf]\nsubjectAltName=IP:127.0.0.1\n',
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-config',
      config,
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  );
  return { key: await readFile(key), cert: await readFile(cert) };
}

// The former service-only Manager check could not prove joined credentials, transfer, or legacy
// routing. Use one TLS listener with the real app, transport and stopped-schema fixture.
test('a joined machine syncs and reads Manager artifacts across the ID cutover', async () => {
  const start = performance.now();
  const root = await mkdtemp(join(await realpath(tmpdir()), 'manager-artifact-sync-'));
  try {
    const path = await migrated_home(root);
    const tls = await loopback_certificate(root);
    const database = createDatabase(path);
    const media = new AbortController();
    const changes = new ChangeSignal();
    const registry = new HomeExecutorRegistry(database, new RealClock(), {
      db_path: path,
      changes,
      media_signal: media.signal,
    });
    const files = new FilesService();
    const listener = createServer(tls);
    let client: MachineHttpClient | undefined;
    let close_app: (() => Promise<void>) | undefined;
    const options = () => ({ deadline: performance.now() / 1000 + 5 });
    try {
      database.write(seed_home_machine_row);
      listener.listen(0, '127.0.0.1');
      await once(listener, 'listening');
      const address = listener.address()!;
      if (typeof address === 'string') throw new Error('Expected a loopback TLS listener');
      const origin = `https://127.0.0.1:${address.port}`;
      const config = loadConfig(undefined, {
        PLAN_DB_PATH: path,
        PLAN_TEST_MODE: '1',
        PLAN_TRUSTED_INGRESS_PROVIDER: 'tailscale',
        PLAN_TRUSTED_INGRESS_ALLOWED_LOGIN: owner_login,
        PLAN_TRUSTED_INGRESS_CANONICAL_ORIGIN: origin,
      });
      const app = await createApp(config, {
        database,
        changes,
        executor: registry,
        areas: [
          { prefix: '/', routes: file_routes },
          { prefix: '/api', routes: machine_routes },
        ],
      });
      close_app = () => app.close();
      await app.ready();
      listener.on('request', (request, response) => {
        request.rawHeaders.push('tailscale-user-login', owner_login);
        request.headers['tailscale-user-login'] = owner_login;
        app.server.emit('request', request, response);
      });
      const enrollment = await app.inject({
        method: 'POST',
        url: '/api/machines',
        remoteAddress: '127.0.0.1',
        headers: { 'tailscale-user-login': owner_login },
        payload: { name: 'Joined artifact proof', platform: process.platform },
      });
      expect(enrollment.statusCode).toBe(200);
      const grant = enrollment.json<{ machine_id: string; credential: string }>();
      const unexpected = async () => {
        throw new Error('The artifact proof does not start a provider conversation');
      };
      registry.get(grant.machine_id)!.runs.conversations = {
        emit_answer: unexpected,
        retire_replaced_remote_child: unexpected,
        resume_undelivered_prompt: unexpected,
        await_late_steer: unexpected,
        confirm_remote_child_termination: unexpected,
        confirm_remote_prompt_accepted: unexpected,
        reconcile_remote_command: unexpected,
        stop_interrupted_remote_child: unexpected,
      };
      const identity = {
        protocol_version: PROTOCOL_VERSION,
        application_revision: 'a'.repeat(40),
        spool_format_version: 5,
        executor_incarnation: randomUUID(),
        connection_generation: 0,
      };
      client = new MachineHttpClient(origin, grant.machine_id, identity, { tls: { ca: tls.cert } });
      const credential = join(root, 'joined-credential');
      await write_credential(credential, grant.credential);
      await client.ensure_credential(credential);
      const lease = await client.lease({
        identity,
        process_id: process.pid,
        mac_wall_clock_ms: Date.now(),
        queue_depth: 0,
        oldest_item_age_ms: null,
        waiting_conversations: [],
        waiting_conversations_truncated: false,
        working_turns: [],
        admission_stopped: false,
        cleanup_uncertainties: [],
      });
      expect('error' in lease).toBe(false);
      expect(registry.is_present(grant.machine_id)).toBe(true);
      const joined = client;
      const transfer = new MachineFileTransport(joined, files);
      const read = (family: string, id: string, leaf: string) =>
        joined.sessions.request(
          {
            loop: 'reads',
            method: 'GET',
            path: `/files/${family}/${id}/artifacts/${leaf}`,
            timeout: 5,
          },
          {},
          async (response) => [
            response.statusCode,
            (await read_bounded(response, 4096)).toString(),
          ],
        );
      const assert_bytes = async (leaf: string, bytes: string) => {
        expect(await read('sprint-items', old_id, leaf)).toEqual([200, bytes]);
        expect(await read('managers', current_id, leaf)).toEqual([200, bytes]);
      };
      await assert_bytes('saved.txt', 'before cutover');
      const source = join(root, 'joined-report.txt');
      const manifest = (id: string, bytes: string) => ({
        scope: 'manager' as const,
        owner_id: id,
        relative_path: report,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        byte_count: Buffer.byteLength(bytes),
      });
      const upload = async (id: string, bytes: string) => {
        await writeFile(source, bytes);
        await transfer.upload_ticket_file(manifest(id, bytes), source);
      };
      database.write((tx) => {
        tx.run(
          "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,machine_id) VALUES ('report-conversation','codex',?,'full',1,?)",
          [root, grant.machine_id],
        );
        tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,NULL)', [
          `manager_${current_id}`,
        ]);
      });
      await expect(upload(old_id, 'first version')).rejects.toMatchObject({ code: 'retry_later' });
      database.write((tx) =>
        tx.run("UPDATE agents SET conversation_id='report-conversation' WHERE agent_key=?", [
          `manager_${current_id}`,
        ]),
      );
      for (const id of [old_id, current_id]) {
        await upload(id, 'first version');
        await assert_bytes(report, 'first version');
        await upload(id, 'replacement version');
        await assert_bytes(report, 'replacement version');
        await transfer.remove_ticket_file(manifest(id, 'replacement version'));
        expect((await read('sprint-items', old_id, report))[0]).toBe(404);
        expect((await read('managers', current_id, report))[0]).toBe(404);
      }
      await upload(current_id, 'preserved');
      const target = join(root, 'files/managers', current_id, 'artifacts');
      expect(
        await verified_version(join(target, report), manifest(current_id, 'preserved')),
      ).not.toBeNull();
      await symlink(join(root, 'files/managers', current_id), join(target, 'linked'));
      await expect(
        transfer.upload_ticket_file(
          { ...manifest(old_id, 'preserved'), relative_path: 'linked/report.txt' },
          source,
        ),
      ).rejects.toMatchObject({ code: 'validation' });
      const corrupt = manifest(old_id, 'something');
      const response = await joined.sessions.request(
        {
          loop: 'items',
          method: 'PUT',
          path: `/api/executor/ticket-files/${corrupt.sha256}`,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(corrupt.byte_count),
            'X-Panels-File-Upload': Buffer.from(JSON.stringify(corrupt)).toString('base64url'),
          },
          body: Buffer.from('corrupted'),
          timeout: 5,
        },
        joined.headers,
        async (reply) => {
          const body = JSON.parse((await read_bounded(reply, 4096)).toString());
          return { status: reply.statusCode, code: body.error?.code };
        },
      );
      expect(response).toEqual({ status: 400, code: 'validation' });
      await assert_bytes(report, 'preserved');
      database.write((tx) =>
        tx.run(
          "UPDATE conversations SET machine_id=? WHERE conversation_id='report-conversation'",
          [HOME_MACHINE_ID],
        ),
      );
      await expect(upload(current_id, 'foreign version')).rejects.toMatchObject({
        code: 'agent_forbidden',
      });
      await expect(
        transfer.remove_ticket_file(manifest(old_id, 'preserved')),
      ).rejects.toMatchObject({ code: 'agent_forbidden' });
      await assert_bytes(report, 'preserved');
      console.info('MANAGER_ARTIFACT_SYNC', {
        platform: process.platform,
        arch: process.arch,
        protocol: PROTOCOL_VERSION,
        elapsed_ms: Math.round(performance.now() - start),
        listeners: 1,
        migrated_copy: 'read',
        legacy_and_current: 'create/replace/delete/read',
        invalid_uploads: 'refused',
      });
    } finally {
      media.abort();
      const stopped = await Promise.allSettled([
        client?.stop(options()),
        files.stop(options()),
        registry.stop(options()),
      ]);
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      try {
        await close_app?.();
      } finally {
        database.close();
      }
      for (const result of stopped) if (result.status === 'rejected') throw result.reason;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
