import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { createDatabaseFromSeed, createReadAccess } from '../core/database/index.ts';
import { application_schema_seed } from '../core/database/admission.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import { registerCoreRoutes } from '../core/routes.ts';
import {
  CLIENT_COMPATIBILITY,
  client_supported_now,
  supported_machine_versions,
} from './policy.ts';
import { parse_client_identity } from './identity.ts';
import { client_version_meta } from './meta.ts';
import { list_client_versions } from './data.ts';
import { WriteAdmission } from '../environments/write_admission.ts';

// Distinct risk: a native forward without Origin bypasses compatibility, or a rejected
// declaration disappears from diagnostics. Reuse Fastify inject and the schema seed.
test('declared versions gate incompatible reads and writes and accepted device versions survive a database reopen', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-client-versions-'));
  const path = join(root, 'test.sqlite');
  const database = createDatabaseFromSeed(path, application_schema_seed, () => {});
  const app = Fastify();
  const config = loadConfig(undefined, {
    PLAN_DB_PATH: path,
    PLAN_TEST_MODE: '1',
    PLAN_APP_SHA: 'a'.repeat(40),
  });
  const clock = buildClock(config);
  const admission = new WriteAdmission(join(root, 'barrier'));
  installMiddleware(app, config, admission, undefined, { database, clock });
  await registerCoreRoutes(app, config, clock, root, database);
  let writes = 0;
  app.post('/api/write', async () => {
    writes++;
    return { ok: true };
  });
  let close_during_content = false;
  let escaped_start: (() => boolean) | null = null;
  app.post('/api/chief/conversation/send', async () => {
    // Cross the real boundary: admission closes after the handler accepts the send.
    if (close_during_content) {
      await Promise.resolve();
      admission.close('update', 'sends_closed');
    }
    const retained_context = AsyncLocalStorage.snapshot();
    escaped_start = () => retained_context(() => admission.lease('send', (admitted) => admitted));
    return admission.lease('send', (admitted) => {
      if (!admitted) throw admission.refusal();
      writes++;
      return { ok: true };
    });
  });
  app.get('/api/updates', async () => ({ state: 'updating' }));
  app.post('/api/updates/attempts/:attempt/machines/:machine/retry', async () => ({ ok: true }));
  app.post('/api/updates/install', async () => ({ ok: true }));
  app.get('/api/ticket-status', async () => ({ ticket_status: 'agent_owned' }));
  const identity = {
    kind: 'desktop',
    device_id: 'desktop-one',
    version: '0.0.1',
    bridge_version: 3,
  };
  const headers = (value: unknown) => ({ 'x-panels-client': JSON.stringify(value) });
  const saved = () =>
    database.read(list_client_versions).filter((identity) => identity.kind === 'desktop');
  try {
    expect((await app.inject({ method: 'POST', url: '/api/write' })).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/write',
          headers: headers({ ...identity, bridge_version: undefined }),
        })
      ).statusCode,
    ).toBe(426);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/write',
          headers: headers({ ...identity, bridge_version: 0 }),
        })
      ).statusCode,
    ).toBe(426);
    expect(saved()).toEqual([{ ...identity, bridge_version: 0 }]);
    const meta = await app.inject({
      url: '/api/meta',
      headers: headers({ ...identity, bridge_version: 0 }),
    });
    expect(meta.statusCode).toBe(200);
    expect(meta.headers['cache-control']).toBe('no-store');
    expect(meta.json()).toEqual({
      test_mode: true,
      ios_home_compatibility_level: 1,
      app_sha: 'a'.repeat(40),
      compatibility: CLIENT_COMPATIBILITY,
      screens: null,
      waiting_screens: null,
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/write', headers: headers(identity) }))
        .statusCode,
    ).toBe(200);
    expect(saved()).toEqual([identity]);
    const newer = { ...identity, version: '0.0.2', bridge_version: 4 };
    expect(
      (await app.inject({ method: 'POST', url: '/api/write', headers: headers(newer) })).statusCode,
    ).toBe(200);
    // The record describes the last version sent, even when the endpoint does not exist.
    const latest = { ...newer, version: '0.0.3' };
    expect((await app.inject({ url: '/api/missing', headers: headers(latest) })).statusCode).toBe(
      404,
    );
    expect(saved()).toEqual([latest]);
    config.trusted_ingress_provider = 'tailscale';
    config.trusted_ingress_allowed_login = 'owner@example.test';
    config.trusted_ingress_canonical_origin = 'https://panels.example';
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/write',
          headers: { ...headers(identity), origin: 'https://other.example' },
        })
      ).statusCode,
    ).toBe(403);
    expect(saved()).toEqual([latest]);
    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/write',
      headers: { 'x-panels-client': [JSON.stringify(identity), JSON.stringify(identity)] },
    });
    expect(duplicate.statusCode).toBe(400);
    expect(
      (await app.inject({ url: '/api/meta', headers: { 'x-panels-client': '{bad' } })).statusCode,
    ).toBe(400);
    // Old native clients decode strings but misclassify the renamed status (builds 9-10), read a
    // send accepted for delivery as final and lose Try Again for a later refusal (builds 11-12),
    // or follow live updates over the retired event streams (builds 13-15, desktop bridge 2).
    // Refuse ordinary reads and actions while the old shell can follow its current update.
    const before_old_clients = writes;
    const old_desktop = headers({ ...identity, bridge_version: 2 });
    expect((await app.inject({ url: '/api/ticket-status', headers: old_desktop })).statusCode).toBe(
      426,
    );
    expect(
      (await app.inject({ method: 'POST', url: '/api/write', headers: old_desktop })).statusCode,
    ).toBe(426);
    expect((await app.inject({ url: '/api/meta', headers: old_desktop })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/updates', headers: old_desktop })).json()).toEqual({
      state: 'updating',
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/updates/attempts/run/machines/desk/retry',
          headers: old_desktop,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: '/api/updates/install', headers: old_desktop }))
        .statusCode,
    ).toBe(426);
    for (let build = 9; build < CLIENT_COMPATIBILITY.ios.minimum_build; build++) {
      const old_ios = { 'x-panels-ios-build': String(build) };
      expect((await app.inject({ url: '/api/ticket-status', headers: old_ios })).statusCode).toBe(
        426,
      );
      expect(
        (await app.inject({ method: 'POST', url: '/api/write', headers: old_ios })).statusCode,
      ).toBe(426);
    }
    expect(writes).toBe(before_old_clients);
    expect(
      (
        await app.inject({
          url: '/api/ticket-status',
          headers: { 'x-panels-ios-build': String(CLIENT_COMPATIBILITY.ios.minimum_build) },
        })
      ).json(),
    ).toEqual({ ticket_status: 'agent_owned' });
    expect(
      (await app.inject({ url: '/api/ticket-status', headers: headers(latest) })).statusCode,
    ).toBe(200);
    const legacy_ios = await app.inject({
      url: '/api/meta',
      headers: { 'x-panels-ios-build': '0' },
    });
    expect(legacy_ios.statusCode).toBe(426);
    expect(legacy_ios.json().error.code).toBe('ios_update_required');
    const ios = await app.inject({
      url: '/api/meta',
      headers: headers({ kind: 'ios', device_id: 'ios-one', version: '1', build: 0 }),
    });
    expect(ios.statusCode).toBe(426);
    const old_page = await app.inject({
      method: 'POST',
      url: '/api/write',
      headers: { 'x-panels-app-sha': 'b'.repeat(40) },
    });
    expect(old_page.statusCode).toBe(409);
    expect(old_page.headers['x-panels-write-admitted']).toBe('false');
    expect(old_page.json().error.code).toBe('screens_outdated');
    // Only explicit pre-admission refusals permit the client to retain and retry a write.
    const before_refusals = writes;
    admission.close('update', 'sends_closed');
    const draining = await app.inject({ method: 'POST', url: '/api/chief/conversation/send' });
    expect(draining.statusCode).toBe(503);
    expect(draining.headers['x-panels-write-admitted']).toBe('false');
    expect(draining.json().error.code).toBe('update_in_progress');
    expect(writes).toBe(before_refusals);
    admission.reopen('update');
    close_during_content = true;
    const accepted = await app.inject({ method: 'POST', url: '/api/chief/conversation/send' });
    expect(accepted.statusCode).toBe(200);
    expect(writes).toBe(before_refusals + 1);
    // An inherited async scope must not authorize a start after the handler settles.
    expect(escaped_start!()).toBe(false);
    admission.reopen('update');
    admission.close('update', 'writes_closed');
    const frozen = await app.inject({ method: 'POST', url: '/api/write' });
    expect(frozen.statusCode).toBe(503);
    expect(frozen.headers['x-panels-write-admitted']).toBe('false');
    expect(frozen.json().error.code).toBe('update_in_progress');
    admission.reopen('update');
    admission.close('move', 'sealed', 'move');
    const sealed = await app.inject({ method: 'POST', url: '/api/write' });
    expect(sealed.statusCode).toBe(503);
    expect(sealed.headers['x-panels-write-admitted']).toBe('false');
    expect(sealed.json().error.code).toBe('update_in_progress');
    expect(writes).toBe(before_refusals + 1);
    admission.reopen('move', 'move');
  } finally {
    await app.close();
    database.close();
  }
  const reopened = createReadAccess(path);
  try {
    expect(
      reopened.read(list_client_versions).filter((identity) => identity.kind === 'desktop'),
    ).toEqual([{ ...identity, version: '0.0.3', bridge_version: 4 }]);
  } finally {
    reopened.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// Distinct risk: metadata advertises a downloaded release or disagrees with the machine
// admission boundaries. File fixtures and the shared policy prove this without a server.
test('metadata describes optional installed release facts and the actual compatibility boundaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-version-meta-'));
  try {
    expect(client_version_meta(root)).toEqual({ compatibility: CLIENT_COMPATIBILITY });
    const parts = {
      server: { app_sha: 'a', artifact_digest: 'b'.repeat(64) },
      screens: { sha256: 'c'.repeat(64) },
      machines: {
        'linux-x86_64': { archive_sha256: 'd'.repeat(64), build_id: null },
        'darwin-arm64': { archive_sha256: 'e'.repeat(64), build_id: 'machine-build' },
      },
    };
    writeFileSync(
      join(root, 'manifest.json'),
      JSON.stringify({ app_sha: 'a', release_number: 123, parts }),
    );
    expect(client_version_meta(root, 'a')).toEqual({
      compatibility: CLIENT_COMPATIBILITY,
      release_number: 123,
      parts,
    });
    expect(client_version_meta(root, 'b')).toEqual({ compatibility: CLIENT_COMPATIBILITY });
    writeFileSync(join(root, 'manifest.json'), JSON.stringify({ app_sha: 'a' }));
    expect(client_version_meta(root, 'a')).toEqual({ compatibility: CLIENT_COMPATIBILITY });
    const { minimum_protocol_version: min, maximum_protocol_version: max } =
      CLIENT_COMPATIBILITY.machine;
    expect(supported_machine_versions(min, CLIENT_COMPATIBILITY.outbox_format)).toBe(true);
    expect(supported_machine_versions(max, CLIENT_COMPATIBILITY.outbox_format)).toBe(true);
    expect(supported_machine_versions(min - 1, CLIENT_COMPATIBILITY.outbox_format)).toBe(false);
    expect(supported_machine_versions(max + 1, CLIENT_COMPATIBILITY.outbox_format)).toBe(false);
    expect(supported_machine_versions(min, CLIENT_COMPATIBILITY.outbox_format + 1)).toBe(false);
    // The update offer warns only about a device this release still serves.
    const minimum_build = CLIENT_COMPATIBILITY.ios.minimum_build;
    const device = { device_id: 'one', version: '1' };
    expect(client_supported_now({ ...device, kind: 'ios', build: minimum_build })).toBe(true);
    expect(client_supported_now({ ...device, kind: 'ios', build: minimum_build - 1 })).toBe(false);
    expect(client_supported_now({ ...device, kind: 'machine', protocol_version: max })).toBe(true);
    expect(client_supported_now({ ...device, kind: 'machine', protocol_version: max + 1 })).toBe(
      false,
    );
    expect(client_supported_now({ ...device, kind: 'browser' })).toBe(true);
    expect(() =>
      parse_client_identity([
        JSON.stringify({ kind: 'desktop', device_id: 'one', version: '1', bridge_version: true }),
      ]),
    ).toThrow('nonnegative integer');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
