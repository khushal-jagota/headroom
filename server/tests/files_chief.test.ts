import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { fixture, fixture_path, create } from './ticket_fixture.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { routes } from '../files/routes.ts';
import { issue_launch_token } from '../agent_identity/data.ts';
import { managed_href, managed_target_path } from '../files/catalog/links.ts';
// The Chief's home holds private folders beside its reports. Only HTTP proves that the
// route serves a report and refuses those folders, links into them, writes and strangers.
test('the Chief home is served read-only without its private folders', async () => {
  const database = fixture(),
    db = fixture_path(database);
  const ticket = create(database);
  database.write((sql) => {
    sql.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('c_worker','codex','/','full',0)",
    );
    sql.run("UPDATE tickets SET conversation_id='c_worker' WHERE id=?", [ticket.id]);
  });
  const worker = { authorization: `Bearer ${issue_launch_token(database, 'c_worker')}` };
  const home = join(dirname(db), 'files', 'chief');
  for (const folder of ['reports', '.claude', 'tmp'])
    mkdirSync(join(home, folder), { recursive: true });
  for (const file of ['reports/a.md', '.claude/secret.md', 'tmp/secret.md'])
    writeFileSync(join(home, file), file);
  writeFileSync(join(dirname(db), 'outside.md'), 'outside');
  symlinkSync(join(home, '.claude'), join(home, 'reports', 'private'));
  symlinkSync(join(home, 'tmp', 'secret.md'), join(home, 'reports', 'scratch.md'));
  symlinkSync(join(dirname(db), 'outside.md'), join(home, 'reports', 'outside.md'));
  const config = loadConfig(undefined, { PLAN_DB_PATH: db, PLAN_TEST_MODE: '1' });
  const app = await createApp(config, { database, areas: [{ prefix: '', routes }] });
  try {
    const url = '/files/chief/reports/a.md';
    expect((await app.inject({ url, headers: worker })).body).toBe('reports/a.md');
    const served = await app.inject({ url });
    expect(served.statusCode).toBe(200);
    expect(served.body).toBe('reports/a.md');
    for (const path of [
      '.claude/secret.md',
      '%2Eclaude/secret.md',
      'tmp/secret.md',
      'reports/private/secret.md',
      'reports/scratch.md',
      'reports/outside.md',
      'reports',
    ])
      expect((await app.inject({ url: `/files/chief/${path}` })).statusCode, path).toBe(404);
    const stranger = await app.inject({ url, headers: { authorization: 'Bearer unknown' } });
    expect(stranger.json()).toMatchObject({ error: { code: 'agent_forbidden' } });
    for (const method of ['PUT', 'DELETE'] as const) {
      const write = await app.inject({ method, url, payload: { content: 'changed' } });
      expect(write.statusCode).toBeGreaterThanOrEqual(400);
    }
    expect((await app.inject({ url })).body).toBe('reports/a.md');
  } finally {
    await app.close();
  }
  const origin = 'http://planner.local';
  for (const href of ['/files/chief/reports/a.md', '#/preview?source=chief&path=reports%2Fa.md']) {
    const target = managed_href(href, origin);
    expect(target).toBe('/files/chief/reports/a.md');
    expect(managed_target_path(target!)).toBe('reports/a.md');
  }
  expect(managed_href('/files/chief/tmp/secret.md', origin)).toBeNull();
});
