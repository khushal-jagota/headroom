import { afterEach, expect, test, vi } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { generateKeyPairSync, verify } from 'node:crypto';
import type { RequestListener } from 'node:http';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { Runtime } from './supervisor.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { parse_runtime_json, stringify_runtime_json } from './json.ts';
import { DEFAULT_LIMITS } from '../configuration.ts';
import { failure_message } from '../notices.ts';
import type { RunAdmission } from '../contracts.ts';
import type { CredentialResolver } from '../../credentials/contracts.ts';
import { numeric_value } from '../../core/http/numeric_json.ts';
import { fixture } from '../../tests/ticket_fixture.ts';
import { create_credential_in_transaction } from '../../credentials/actions.ts';
import { OWNER } from '../../core/contracts.ts';
import { create_source, submit_script } from '../actions.ts';
import { read_source, read_failure_episode } from '../data.ts';
import { request_run, claim_run, complete_run } from '../run_actions.ts';
import { prepare_admission } from '../admission.ts';
import { create_measure } from '../../measures/actions.ts';
import { DatabaseCredentialResolver, FileCredentialCipher } from '../../credentials/store.ts';
import { SIGNED_TOKEN_EXAMPLE } from '../guidance.ts';

const cleanup: Array<() => void | Promise<void>> = [];
test('source JSON preserves exact integers and approximate numeric types', () => {
  const value = { integer: 900719925474099312345n, reading: 9.007199254740993e20 };
  expect(parse_runtime_json(stringify_runtime_json(value))).toEqual(value);
});
test('source JSON refuses a nonfinite value instead of coercing it to null', () => {
  expect(() => stringify_runtime_json({ value: NaN })).toThrow(RangeError);
});

afterEach(async () => {
  try {
    for (const close of cleanup.splice(0).reverse()) await close();
  } finally {
    vi.unstubAllEnvs();
  }
});
const noCredentials: CredentialResolver = {
  resolve() {
    throw new Error('not available');
  },
};
function admission(script: string, limits: Partial<RunAdmission['limits']> = {}): RunAdmission {
  return {
    script_text: script,
    previous: [],
    limits: { ...DEFAULT_LIMITS, ...limits },
    deadline_monotonic: performance.now() / 1000 + 10,
    run: {
      id: 'run-test',
      source_id: 'source-test',
      mode: 'test',
      trigger: 'test',
      status: 'running',
      source_revision: 1,
      script_revision: 1,
      script_sha256: 'synthetic',
      frozen_at: 1800000000,
      required_outputs: [
        {
          measure_id: 'measure-test',
          definition_revision: 1,
          kind: 'reading',
          timezone: 'UTC',
          period: null,
          required_date: '2026-11-12',
          period_interval: null,
        },
      ],
      dataset_outputs: [
        {
          dataset_id: 'dataset-test',
          definition_revision: 1,
          timezone: 'UTC',
          dimensions: [],
          fields: [{ name: 'value', label: 'Value', unit: 'events', kind: 'count' }],
          required_date: '2026-11-12',
        },
      ],
      history: null,
      schedule_date: null,
      schedule_time: null,
      created_at: 1800000000,
      started_at: 1800000000,
      finished_at: null,
      failure: null,
      metrics: null,
      observation_count: 0,
      dataset_result_count: 0,
      dataset_row_count: 0,
    },
  };
}
test('activity responses use the source response budget once', async () => {
  const script = 'export default async ({agent_activity}) => { await agent_activity({}); };';
  const reply = ['x'.repeat(100)];
  const result = await new Runtime().execute(
    admission(script, { response_bytes: 200 }),
    noCredentials,
    () => reply,
  );
  expect(result.failure).toBeNull();
  expect(result.metrics.response_bytes).toBe(
    Buffer.byteLength(JSON.stringify({ id: 1, value: reply, failure: null }) + '\n'),
  );
});

function module(body: string): string {
  return `export default async function ({context,request,latest,record,record_dataset}) {\n${body}\n}`;
}
async function provider(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('address');
  return `http://127.0.0.1:${address.port}`;
}
// The runner was absent from existing coverage: this proves its actual process/IPC boundary.
test('good child sees frozen data and the exact environment allowlist; parent retains numeric candidates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-source-environment-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const allowed = {
    TZ: 'UTC',
    PATH: '/synthetic/path',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:2',
    NO_PROXY: 'localhost',
    http_proxy: 'http://127.0.0.1:3',
    https_proxy: 'http://127.0.0.1:4',
    no_proxy: '127.0.0.1',
    SSL_CERT_FILE: join(root, 'cert.pem'),
    SSL_CERT_DIR: root,
    NODE_EXTRA_CA_CERTS: join(root, 'extra.pem'),
  };
  for (const [key, value] of Object.entries({
    ...allowed,
    PLAN_DB_PATH: join(root, 'forbidden.sqlite'),
    CODEX_HOME: root,
    CLAUDE_CONFIG_DIR: root,
    UNLISTED_SOURCE_VARIABLE: 'forbidden',
  }))
    vi.stubEnv(key, value);
  const result = await new Runtime().execute(
    admission(
      module(`
    if (!Object.isFrozen(context) || !Object.isFrozen(context.required_outputs)) throw new Error();
    const actual={...process.env}; delete actual.HOME; delete actual.TMPDIR;
    const expected=${JSON.stringify({ ...allowed, LANG: 'C.UTF-8' })};
    if (JSON.stringify(Object.entries(actual).sort()) !== JSON.stringify(Object.entries(expected).sort())) throw new Error();
    if (process.cwd() !== process.env.HOME || process.env.HOME !== process.env.TMPDIR) throw new Error();
    if (!process.execArgv.includes('--max-old-space-size=256')) throw new Error();
    if (await latest('measure-test') !== null) throw new Error();
    await record('measure-test','2026-11-12',9007199254740993n);
    await record('measure-test','2026-11-11',-0);
    await record_dataset('dataset-test','2026-11-12',[{dimensions:{},values:{value:1}}],{query_end_at:1800000000});
  `),
    ),
    noCredentials,
  );
  expect(result.failure).toBeNull();
  expect(result.observations).toHaveLength(2);
  expect(numeric_value(result.dataset_results[0]!.rows[0]!.values.value)).toBe(1);
  expect(numeric_value(result.observations[0]!.value)).toBe(9007199254740992);
  expect(numeric_value(result.observations[1]!.value)).toBe(0);
});
// Failed child output cannot escape into atomic retention or persist an exception secret.
test('failed script discards provisional outputs and retains only safe diagnostics', async () => {
  const result = await new Runtime().execute(
    admission(
      module(`await record('measure-test','2026-11-12',7); throw new Error('synthetic-secret');`),
    ),
    noCredentials,
  );
  expect(result.failure?.code).toBe('runtime_failure');
  expect(result.observations).toEqual([]);
  expect(JSON.stringify(result)).not.toContain('synthetic-secret');
});
test('parent kills a non-cooperative script at its wall deadline', async () => {
  const result = await new Runtime().execute(
    admission(module('while(true) {}'), { wall_seconds: 0.1 }),
    noCredentials,
  );
  expect(result.failure?.code).toBe('budget_exhausted');
  expect(result.failure?.budget).toBe('wall_seconds');
  expect(result.metrics.elapsed_milliseconds).toBeLessThan(3000);
});
test('server interruption cancels an active child and prevents candidate retention', async () => {
  const spawn = vi.spyOn(ChildProcesses.prototype, 'spawn');
  cleanup.push(() => spawn.mockRestore());
  const runtime = new Runtime();
  const result = runtime.execute(
    admission(module("console.log('running'); await new Promise(()=>{});")),
    noCredentials,
  );
  // Cancel once the child's script is running, not after a fixed pause.
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce(), { interval: 5 });
  await once(spawn.mock.results[0]!.value.stdout!, 'data');
  runtime.cancel('run-test');
  expect((await result).failure?.code).toBe('interrupted');
});
test('credential use crosses private IPC from an encrypted temporary store to a local provider', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-source-credential-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const key = join(root, 'key');
  const db = fixture();
  const settings = { principal: OWNER, now: 1800000000, key_path: key };
  db.write((sql) =>
    create_credential_in_transaction(
      sql,
      {
        reference: { scheme: 'local', name: 'local-provider' },
        auth_kind: 'bearer',
        secret: { kind: 'bearer', token: 'synthetic-only-token' },
      },
      settings,
    ),
  );
  let authorization: string | undefined;
  const url = await provider((request, response) => {
    authorization = request.headers.authorization;
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/fail') {
      response.writeHead(401);
      response.end(`{"error":"synthetic refusal of ${authorization}"}`);
    } else response.end('{"value":12.5}');
  });
  // The canonical collection below proves the same encrypted credential/HTTP path.
  const source = db.write((sql) =>
    create_source(
      sql,
      {
        name: 'Credential-backed collection',
        scope: { project_id: 'project_vylo', account: 'local-provider' },
        responsible: { kind: 'chief', id: 'chief' },
      },
      settings,
    ),
  );
  const measure = db.write((sql) =>
    create_measure(
      sql,
      {
        project_id: 'project_vylo',
        source_id: source.id,
        name: 'Provider value',
        unit: 'items',
        origin: 'taken',
        kind: 'reading',
        timezone: 'UTC',
        period: null,
        formula: null,
      },
      settings.now,
    ),
  );
  const collect = async (providerPath: string) => {
    const selected = db.write((sql) =>
      submit_script(
        sql,
        source.id,
        {
          expected_revision: read_source(sql, source.id).source_revision,
          text: module(
            `const response=await request(${JSON.stringify(url + providerPath)},{credential_ref:'local-provider'}); response.raise_for_status(); const output=context.required_outputs[0]; await record(output.measure_id,output.required_date,(await response.json()).value);`,
          ),
        },
        settings,
      ),
    );
    const queued = db.write((sql) =>
      request_run(sql, source.id, {
        mode: 'collection',
        history: null,
        expected_script_revision: selected.active_script!.revision,
        principal: OWNER,
        now: settings.now,
      }),
    );
    const claimed = db.write((sql) => claim_run(sql, queued.id, { now: settings.now }));
    expect(claimed).not.toBeNull();
    const [prepared, resolver] = prepare_admission(db, claimed!, { key_path: key });
    const executed = await new Runtime().execute(prepared, resolver);
    const completed = db.write((sql) =>
      complete_run(sql, queued.id, executed, { now: settings.now }),
    );
    return { executed, completed };
  };
  const collected = await collect('');
  expect(collected.executed.failure).toBeNull();
  expect(collected.completed.run.status).toBe('succeeded');
  expect(collected.completed.run.observation_count).toBe(1);
  expect(
    db.read(
      (sql) =>
        sql.get<{ value: number }>('SELECT value FROM measure_observations WHERE measure_id=?', [
          measure.id,
        ])!.value,
    ),
  ).toBe(12.5);
  const failed = await collect('/fail');
  expect(failed.executed.failure).toMatchObject({ code: 'http_error', http_status: 401 });
  expect(failed.executed.observations).toEqual([]);
  expect(failed.completed.run.status).toBe('failed');
  expect(authorization).toBe('Bearer synthetic-only-token');
  expect(failed.completed.run.failure?.response_body).toBe(
    '{"error":"synthetic refusal of [redacted]"}',
  );
  expect(JSON.stringify(failed)).not.toContain('synthetic-only-token');
  const episode = db.read((sql) => read_failure_episode(sql, source.id));
  expect(episode).toMatchObject({
    source_id: source.id,
    episode: 1,
    latest_run_id: failed.completed.run.id,
    closed_at: null,
  });
  const notice = db.read((sql) =>
    sql.get<Record<string, unknown>>('SELECT * FROM needs WHERE measure_source_id=?', [source.id]),
  );
  expect(notice).toMatchObject({
    kind: 'source_failure_notice',
    measure_source_id: source.id,
    source_episode: 1,
    source_responsibility_revision: 1,
    recipient_kind: 'chief',
    recipient_id: 'chief',
    state: 'open',
  });
  expect(
    db.read((sql) =>
      sql.get<{ value: number; run_id: string }>(
        'SELECT value,run_id FROM measure_observations WHERE measure_id=?',
        [measure.id],
      ),
    ),
  ).toEqual({ value: 12.5, run_id: collected.completed.run.id });
  db.close();
});
// Risk: a fields credential does not reach the script, or the published App Store Connect
// example signs a token Apple rejects (DER in place of raw ES256, wrong claims). The bearer
// test above covers only header credentials. This runs the guidance example itself.
test('a fields credential reaches the script, which signs its own App Store Connect token', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-source-fields-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const key_path = join(root, 'key');
  const db = fixture();
  cleanup.push(() => db.close());
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const private_key = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  db.write((sql) =>
    create_credential_in_transaction(
      sql,
      {
        reference: { scheme: 'local', name: 'synthetic-app-store-connect' },
        auth_kind: 'fields',
        secret: {
          kind: 'fields',
          fields: { key_id: 'SYNTHKEY01', issuer_id: 'synthetic-issuer', private_key },
        },
      },
      { principal: OWNER, now: 1800000000, key_path },
    ),
  );
  const credentials: CredentialResolver = {
    resolve: (reference) =>
      db.read((sql) =>
        new DatabaseCredentialResolver(sql, new FileCredentialCipher(key_path, true)).resolve(
          reference,
        ),
      ),
  };
  let token = '';
  const url = await provider((request, response) => {
    token = (request.headers.authorization ?? '').replace(/^Bearer /, '');
    response.setHeader('Content-Type', 'application/json');
    response.end('{"data":[{"id":"1"},{"id":"2"}]}');
  });
  const script = SIGNED_TOKEN_EXAMPLE.replace('https://api.appstoreconnect.apple.com', url).replace(
    'example-app-store-connect',
    'synthetic-app-store-connect',
  );
  const result = await new Runtime().execute(admission(script), credentials);
  expect(result.failure).toBeNull();
  expect(result.observations.map((o) => [o.measure_id, numeric_value(o.value)])).toEqual([
    ['measure-test', 2],
  ]);
  const [header, payload, signature] = token.split('.');
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
  expect(decode(header!)).toEqual({ alg: 'ES256', kid: 'SYNTHKEY01', typ: 'JWT' });
  const claims = decode(payload!);
  expect(claims).toMatchObject({ iss: 'synthetic-issuer', aud: 'appstoreconnect-v1' });
  expect(claims.exp - claims.iat).toBeLessThanOrEqual(20 * 60);
  expect(
    verify(
      'sha256',
      Buffer.from(header + '.' + payload),
      { key: pair.publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature!, 'base64url'),
    ),
  ).toBe(true);
  // request() has no header form for named fields, so it refuses one by name.
  const refused = await new Runtime().execute(
    admission(
      module(
        `await request(${JSON.stringify(url)},{credential_ref:'synthetic-app-store-connect'});`,
      ),
    ),
    credentials,
  );
  expect(refused.failure).toMatchObject({ code: 'credential_unavailable' });
  expect(JSON.stringify([result, refused])).not.toContain('PRIVATE KEY');
});
// A detached descendant can retain stdout after the owned child exits. Its exact
// recorded PID is test-owned and is always killed, including assertion failures.
test('a detached descendant cannot prevent direct-child reaping', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-source-descendant-'));
  const pidPath = join(root, 'pid');
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const running = new Runtime().execute(
    admission(
      module(`
    const {spawn}=await import('node:child_process');
    const {writeFileSync}=await import('node:fs');
    const child=spawn(process.execPath,['-e','setTimeout(()=>{},10000)'],{detached:true,stdio:['ignore',1,2]});
    writeFileSync(${JSON.stringify(pidPath)},String(child.pid)); child.unref();
  `),
    ),
    noCredentials,
  );
  try {
    const result = await Promise.race([
      running,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('direct child did not reap')), 1500);
      }),
    ]);
    expect(result.failure).toBeNull();
  } finally {
    clearTimeout(timeout);
    if (existsSync(pidPath)) {
      const pid = Number(readFileSync(pidPath, 'utf8'));
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      }
    }
    await running;
    rmSync(root, { recursive: true, force: true });
  }
});
// Smaller configured limits exercise real enforcement without consuming production budgets on the VPS.
test('stdout and private control frames share the output byte budget', async () => {
  for (const [body, ordinaryBytes] of [
    ["process.stdout.write('x'.repeat(4096));", 4096],
    ["console.log('x'.repeat(4096));", 4097],
    ["await record('measure-test','2026-11-12',1,{limitation:'x'.repeat(4096)});", 0],
  ] as const) {
    const result = await new Runtime().execute(
      admission(module(body), { output_bytes: 1024 }),
      noCredentials,
    );
    expect(result.failure?.budget).toBe('output_bytes');
    expect(failure_message(result.failure)).toBe(
      'The run exceeded an execution limit. Limit: output_bytes.',
    );
    expect(result.metrics.child_output_bytes).toBe(ordinaryBytes);
    expect(result.observations).toEqual([]);
  }
});
test('decoded HTTP bytes accumulate across responses and exhaust the run budget', async () => {
  const url = await provider((_request, response) => response.end('1234567890'));
  const result = await new Runtime().execute(
    admission(
      module(
        `await request(${JSON.stringify(url)}); try { await request(${JSON.stringify(url)}); } catch {}`,
      ),
      { response_bytes: 15 },
    ),
    noCredentials,
  );
  expect(result.failure?.budget).toBe('response_bytes');
  expect(result.metrics.response_bytes).toBe(20);
});
// Binary and failed replies had no coverage across the child boundary: bytes() and the excerpt.
test('a binary reply keeps its bytes inside the request and byte budgets', async () => {
  const file = gzipSync('date\tunits\n2026-11-12\t7\n');
  const url = await provider((_request, response) => response.end(file));
  const result = await new Runtime().execute(
    admission(
      `import { gunzipSync } from 'node:zlib';\n` +
        module(`
    const response = await request(${JSON.stringify(url)});
    const row = gunzipSync(await response.bytes()).toString().split('\\n')[1];
    await record('measure-test','2026-11-12',Number(row.split('\\t')[1]));
  `),
    ),
    noCredentials,
  );
  expect(result.failure).toBeNull();
  expect(numeric_value(result.observations[0]!.value)).toBe(7);
  expect(result.metrics).toMatchObject({ request_count: 1, response_bytes: file.length });
});
// A leaked secret here would be retained in the run record.
test.each([
  ['raise_for_status()', 'response.raise_for_status();', 'http_error'],
  ['a later script error', 'throw new Error();', 'runtime_failure'],
])('a failed reply is kept without credential values after %s', async (_name, then, code) => {
  const url = await provider((request, response) => {
    response.writeHead(403);
    response.end(
      `denied ${request.headers.authorization} ${request.headers['x-signed']} key-7731 ` +
        'x'.repeat(10000),
    );
  });
  const result = await new Runtime().execute(
    admission(
      `export default async function ({request,credential_fields}) {
        const {key_id} = await credential_fields('signing');
        const response = await request(${JSON.stringify(url)}, {
          headers: {Authorization: 'Bearer derived-token', 'X-Signed': 'derived-signature'},
        });
        ${then}
      }`,
    ),
    { resolve: () => ({ secret: { kind: 'fields', fields: { key_id: 'key-7731' } } }) as never },
  );
  expect(result.failure).toMatchObject({ code, http_status: 403 });
  const body = result.failure!.response_body!;
  expect(body.startsWith('denied [redacted] [redacted] [redacted] x')).toBe(true);
  expect(body).not.toMatch(/derived|key-7731/);
  expect(body).toHaveLength(4096);
});
test('V8 old-space exhaustion is a safe budget failure and the child is reaped', async () => {
  const result = await new Runtime().execute(
    admission(module('const held=[]; while(true) held.push(new Array(100000).fill(42));'), {
      heap_megabytes: 32,
    }),
    noCredentials,
  );
  expect(result.failure?.budget).toBe('heap_bytes');
  expect(result.observations).toEqual([]);
  // Pipe chunks have no message boundary. Exercise both diagnostic markers with
  // a real child and a delay between writes, without another test host.
  for (const marker of ['JavaScript heap out of memory', 'Reached heap limit']) {
    const middle = Math.floor(marker.length / 2);
    const split = await new Runtime().execute(
      admission(
        module(`
        await new Promise(resolve => process.stderr.write(${JSON.stringify(marker.slice(0, middle))}, resolve));
        await new Promise(resolve => setTimeout(resolve, 25));
        await new Promise(resolve => process.stderr.write(${JSON.stringify(marker.slice(middle))}, resolve));
        process.exit(1);
      `),
        { wall_seconds: 1 },
      ),
      noCredentials,
    );
    expect(split.failure?.budget).toBe('heap_bytes');
    expect(split.observations).toEqual([]);
    expect(JSON.stringify(split)).not.toContain(marker);
  }
});
