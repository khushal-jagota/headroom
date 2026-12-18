const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { ScreenStore, hash, verifyPayload } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'screens/store.js'));
const { ScreenController } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'screens/controller.js'));
const { observeScreenStart } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'screens/observer.js'));
const { SCREEN_START_TIMEOUT_MS, WORKSPACE_STABLE_MS, MAX_SCREEN_LOG_BYTES } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'screens/configuration.js'));
const loadFailure = { event: 'did-fail-load', code: -20 };
function payload(text) {
  const bytes = Buffer.from(text);
  const manifest = { version: 1, files: [{ path: 'web/dist/index.html', sha256: hash(bytes) }] };
  return { digest: hash(JSON.stringify(manifest)), value: { manifest, files: { 'web/dist/index.html': bytes.toString('base64') } } };
}
function host(t) {
  const root = mkdtempSync(join(tmpdir(), 'panels-screen-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const baseline = join(root, 'baseline');
  mkdirSync(baseline);
  return { root, store: new ScreenStore(join(root, 'screens'), baseline) };
}
// New risks beyond the signed probe: malformed network payloads must never write paths,
// and a cached copy must be rechecked after disk changes. No browser host is needed.
test('payload admission rejects tampered bytes and escaping paths, and startup rechecks disk', t => {
  const { root, store } = host(t);
  const good = payload('good');
  const corrupt = structuredClone(good.value);
  corrupt.files['web/dist/index.html'] = Buffer.from('bad').toString('base64');
  assert.throws(() => store.install(corrupt, good.digest), /mismatch/);
  const climb = { version: 1, files: [{ path: 'web/dist/../../../outside', sha256: hash('bad') }] };
  assert.throws(() => verifyPayload({ manifest: climb, files: {} }, hash(JSON.stringify(climb))), /Invalid screen file/);
  store.select('server-a');
  store.install(good.value, good.digest);
  store.activate({ digest: good.digest, appSha: 'release-a' });
  store.ready();
  writeFileSync(join(store.root, 'web/dist/index.html'), 'disk changed');
  store.select('server-a');
  assert.equal(store.current, null);
  assert.equal(store.root, store.baseline);
  assert.equal(existsSync(join(root, 'outside')), false);
});
// New failure boundary: a process can die before the page reports ready. The persisted
// trial must roll back once and remain rejected across probes/restarts.
test('unconfirmed startup rolls back once, retains waiting copies, and isolates another server', t => {
  const { store } = host(t);
  const a = payload('a'), b = payload('b'), c = payload('c'), waiting = payload('waiting'), obsolete = payload('obsolete');
  store.select('server-a');
  store.install(a.value, a.digest); store.activate({ digest: a.digest, appSha: 'a' }); store.ready();
  store.install(b.value, b.digest); store.activate({ digest: b.digest, appSha: 'b' });
  store.install(c.value, c.digest); store.activate({ digest: c.digest, appSha: 'c' });
  const restarted = new ScreenStore(store.folder, store.baseline);
  restarted.select('server-a');
  assert.equal(restarted.current.digest, a.digest);
  assert.equal(restarted.rejected, c.digest);
  restarted.install(waiting.value, waiting.digest); restarted.waiting = waiting.digest;
  restarted.install(obsolete.value, obsolete.digest); restarted.cleanup();
  assert.equal(restarted.verify(waiting.digest), true);
  assert.equal(existsSync(join(store.folder, obsolete.digest)), false);
  const resumed = new ScreenStore(store.folder, store.baseline);
  resumed.select('server-a');
  assert.equal(resumed.waiting, waiting.digest);
  assert.equal(resumed.verify(waiting.digest), true);
  resumed.select('server-b');
  assert.equal(resumed.waiting, null);
  assert.equal(resumed.current, null);
  assert.equal(resumed.root, resumed.baseline);
  assert.equal(existsSync(join(store.folder, waiting.digest)), false);
});
function controller(t, overrides = {}) {
  const { store } = host(t);
  const copy = payload('new');
  let allowed = false;
  let hasWindow = true;
  let appSha = 'release-a';
  let currentDigest = copy.digest;
  let address = 'server-a';
  const calls = [], presentations = [], reads = { meta: 0 };
  const meta = () => ({ screens: { sha256: currentDigest }, waiting_screens: null, app_sha: appSha, compatibility: { desktop_shell: { minimum_bridge_version: 2 } } });
  const dependencies = {
    address: () => address,
    canActivate: () => hasWindow,
    request: async path => { if (path === '/api/meta') reads.meta++; return new Response(JSON.stringify(path === '/api/meta' ? meta() : copy.value), { headers: { 'content-type': 'application/json' } }); },
    requireBridgeVersion: async floor => { calls.push(floor); return allowed; },
    present: (value, action) => presentations.push({ value, action }),
    ...overrides,
  };
  return { store, copy, calls, presentations, reads, controller: new ScreenController(store, dependencies),
    allow: () => { allowed = true; }, close: () => { hasWindow = false; }, open: () => { hasWindow = true; }, sha: value => { appSha = value; }, address: value => { address = value; }, digest: value => { currentDigest = value; } };
}
// The updater proof does not prove screen activation order, rejection persistence, or
// same-screen/new-server release guards. Exercise the native owner without Electron.
test('activation waits for the bridge and a window, binds the release, and never retries rollback', async t => {
  const host = controller(t);
  await host.controller.connect();
  assert.equal(host.store.current, null);
  assert.deepEqual(host.calls, [2]);
  // A download rereads the server before it trusts the bridge floor.
  assert.equal(host.reads.meta, 2);
  host.allow(); host.close();
  await host.controller.check();
  assert.equal(host.store.pending, false);
  host.open(); await host.controller.check();
  assert.equal(host.store.current.digest, host.copy.digest);
  assert.equal(host.store.pending, true);
  host.controller.ready();
  // A steady check reads the server once; a replacement keeps its confirming read.
  let reads = host.reads.meta;
  await host.controller.check();
  assert.equal(host.reads.meta - reads, 1);
  reads = host.reads.meta;
  host.sha('release-b'); await host.controller.check();
  assert.equal(host.reads.meta - reads, 2);
  assert.equal(host.store.current.appSha, 'release-b');
  host.controller.failed(loadFailure);
  assert.equal(host.store.current.appSha, 'release-a');
  assert.equal(host.controller.recovery, 'update');
  assert.equal(host.presentations.at(-1).value.screenRecovery, 'update');
  const before = host.calls.length;
  await host.controller.check();
  assert.equal(host.calls.length, before);
  assert.equal(host.store.current.appSha, 'release-a');
  await host.controller.retry();
  assert.equal(host.store.current.appSha, 'release-b');
  assert.equal(host.controller.recovery, null);
  assert.equal(host.presentations.at(-1).value.screenRecovery, null);
  assert.equal(host.store.pending, true);
});
// Startup rollback cannot prove that a verified workspace survives a late
// version check, or that another failure waits for an explicit retry.
test('runtime recovery keeps the active copy and waits for manual retry after one attempt', async t => {
  const host = controller(t);
  host.allow();
  await host.controller.connect();
  host.controller.ready();
  const active = host.store.current;
  host.sha('release-b');
  const probe = host.controller.check();
  host.controller.failed(loadFailure);
  await probe;
  assert.equal(host.controller.awaitingReady, true);
  assert.equal(host.presentations.at(-1).value.screenRecovery, null);
  assert.equal(host.presentations.at(-1).action, 'reload');
  assert.equal(host.store.pending, false);
  host.controller.failed(loadFailure);
  assert.equal(host.presentations.at(-1).value.screenRecovery, 'workspace');
  const count = host.presentations.length;
  await host.controller.check();
  host.controller.failed(loadFailure);
  assert.equal(host.presentations.length, count);
  await host.controller.retry();
  assert.equal(host.controller.awaitingReady, true);
  assert.equal(host.store.current, active);
  assert.equal(host.store.rejected, null);
  host.controller.ready();
  assert.equal(host.controller.awaitingReady, false);
  await host.controller.check();
  assert.equal(host.store.current.appSha, 'release-b');
});
// A briefly ready renderer must not feed an endless crash/reload loop.
test('a second crash soon after ready needs Try again, but a stable workspace can retry automatically', async t => {
  const host = controller(t);
  host.allow();
  await host.controller.connect();
  host.controller.ready();
  t.mock.timers.enable({ apis: ['Date'] });
  const exit = { event: 'render-process-gone', reason: 'killed' };
  host.controller.failed(exit);
  assert.equal(host.presentations.at(-1).action, 'navigate');
  host.controller.ready();
  t.mock.timers.tick(3000);
  host.controller.failed(exit);
  assert.equal(host.presentations.at(-1).value.screenRecovery, 'workspace');
  await host.controller.retry();
  host.controller.ready();
  t.mock.timers.tick(WORKSPACE_STABLE_MS);
  host.controller.failed(exit);
  assert.equal(host.controller.reopening, true);
  assert.equal(host.store.rejected, null);
});
// The controller alone cannot distinguish a frame error from a workspace
// failure, or tell whether the native observer still enforces the deadline.
test('only a failed main workspace load starts recovery and an unready retry times out', async t => {
  const host = controller(t);
  host.allow();
  await host.controller.connect();
  host.controller.ready();
  const url = 'panels://app/#/review';
  const contents = Object.assign(new EventEmitter(), {
    getURL: () => url,
    executeJavaScript: async () => false,
  });
  const window = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false });
  const logs = join(host.store.folder, 'logs');
  const file = join(logs, 'screen-failures.jsonl');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  observeScreenStart(window, host.controller, logs);
  const fail = (code, address, main) => contents.emit('did-fail-load', {}, code, '', address, main);
  const before = host.presentations.length;
  fail(-20, url, false);
  fail(-3, url, true);
  fail(-20, 'panels://app/files/artifact.html', true);
  fail(-20, 'panels://setup/', true);
  assert.equal(host.presentations.length, before);
  assert.equal(existsSync(file), false);
  fail(-20, url, true);
  assert.equal(host.presentations.length, before + 1);
  assert.equal(host.controller.reopening, true);
  const first = readFileSync(file, 'utf8');
  const { at, ...record } = JSON.parse(first);
  assert.ok(Number.isFinite(Date.parse(at)));
  assert.deepEqual(record, { ...loadFailure, startupPending: false, reopening: false });
  // Rotate at the deadline without losing the first event.
  writeFileSync(file, first.padEnd(MAX_SCREEN_LOG_BYTES));
  contents.emit('did-start-navigation', {}, url, false, true);
  contents.emit('did-finish-load');
  await Promise.resolve();
  t.mock.timers.tick(SCREEN_START_TIMEOUT_MS - 1);
  assert.equal(host.controller.recovery, null);
  t.mock.timers.tick(1);
  assert.equal(host.presentations.at(-1).value.screenRecovery, 'workspace');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).event, 'timeout');
  assert.equal(readFileSync(file + '.1', 'utf8').trim(), first.trim());
  assert.equal(host.store.rejected, null);
});
// The store rollback test does not prove that a new controller blocks rejected screens.
// Reuse its native host and prove the persisted recovery state without an Electron host.
test('startup rollback selects native recovery, and a failed handoff postpones activation', async t => {
  let prepared = false;
  let canceled = 0;
  const first = controller(t, { prepareActivation: async () => prepared, cancelActivation: () => { canceled++; } });
  first.allow();
  await first.controller.connect();
  assert.equal(first.store.current, null);
  assert.equal(canceled, 1);
  prepared = true;
  await first.controller.check();
  assert.equal(first.store.pending, true);
  assert.equal(canceled, 1);
  const presentations = [];
  const restarted = new ScreenController(first.store, {
    address: () => 'server-a', canActivate: () => true,
    request: async () => new Response(JSON.stringify({ screens: { sha256: first.copy.digest }, app_sha: 'release-a' })),
    requireBridgeVersion: async () => true,
    present: (value) => presentations.push(value),
  });
  await restarted.connect();
  assert.equal(first.store.rejected, first.copy.digest);
  assert.equal(restarted.recovery, 'update');
  assert.equal(presentations.at(-1).screenRecovery, 'update');
  // A rollback or server change between handoff and confirmation must release the old renderer.
  const changed = controller(t, {
    prepareActivation: async () => { changed.sha('release-after-handoff'); return true; },
    cancelActivation: () => { canceled++; },
  });
  changed.allow();
  await changed.controller.connect();
  assert.equal(changed.store.current, null);
  assert.equal(canceled, 2);
  await changed.controller.check();
  assert.equal(changed.store.current.appSha, 'release-after-handoff');
  assert.equal(canceled, 2);
});
// A late response after Change Server must not install or activate old-server code.
test('a late network result cannot activate after a server change; offline first run uses baseline', async t => {
  t.mock.method(console, 'warn', () => {});
  let release, begin;
  const started = new Promise(resolve => { begin = resolve; });
  const response = new Promise(resolve => { release = resolve; });
  const host = controller(t, { request: () => { begin(); return response; } });
  const connecting = host.controller.connect();
  await started;
  host.address('server-b');
  release(new Response(JSON.stringify({ screens: { sha256: host.copy.digest } })));
  await connecting;
  assert.equal(host.store.current, null);
  assert.equal(host.store.root, host.store.baseline);
  assert.equal(host.presentations.filter(item => item.action !== 'select').length, 0);
  const offline = controller(t, { request: async () => { throw new Error('offline'); } });
  await offline.controller.connect();
  assert.equal(offline.store.root, offline.store.baseline);
});
// The shell page must use ordinary owner HTTP actions with the server release guard.
// Execute its real script in a small DOM adapter with the passive address read; no browser is needed.
test('the old-server page retries discovery and posts the server API update with its release guard', async () => {
  const { runInNewContext } = require('node:vm');
  // Only tree/text/event operations are needed. The browser proof owns layout.
  function element() {
    return {
      children: [], disabled: false, handlers: {}, className: '', id: '',
      get textContent() { return this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); },
      set textContent(value) { this.children = [value]; },
      set innerHTML(_value) { this.children = []; },
      get firstElementChild() { return this.children.find(child => typeof child !== 'string'); },
      append(...children) { for (const child of children) { this.children.push(child); if (typeof child !== 'string') child.parent = this; } },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      setAttribute() {},
      addEventListener(type, handler) { this.handlers[type] = handler; },
      querySelector(selector) { return this.children.filter(child => typeof child !== 'string').map(child =>
        (selector.startsWith('#') ? child.id === selector.slice(1) : child.className.split(' ').includes(selector.slice(1))) ? child : child.querySelector(selector)).find(Boolean) ?? null; },
      remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
    };
  }
  const status = element(), address = element();
  const find = id => id === 'status' ? status : id === 'server-address' ? address : status.querySelector(`#${id}`);
  const calls = [];
  let available = false;
  let refused = false;
  let failedAttempt = false;
  let card;
  let supportsDesktopUpdate = false;
  const navigations = [];
  const script = readFileSync(join(__dirname, '../../server_update_page/server-update.js'), 'utf8');
  const refreshPage = runInNewContext(`${script}\nrefresh;`, {
    document: { getElementById: find, createElement: element, createTextNode: text => text },
    window: { panels: {
      storedServerAddress: async () => 'https://panels.example.ts.net',
      macUpdateAvailable: async () => false,
      supportsDesktopUpdate: async () => supportsDesktopUpdate,
    } },
    location: { assign: url => navigations.push(url) },
    fetch: async (path, options) => {
      calls.push({ path, options });
      if (options?.method === 'POST') return { ok: !refused, status: 409, json: async () => ({ detail: 'Release changed' }) };
      return { ok: true, json: async () => ({ app_sha: 'running-server', available: available ? { app_sha: 'next-server' } : null, allowed_actions: failedAttempt ? ['retry'] : available ? ['update'] : [], attempt: failedAttempt ? { attempt_id: 'failed-attempt' } : null, card }) };
    },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  assert.equal(find('update'), null);
  assert.match(status.textContent, /No server update is ready yet/);
  assert.equal(address.textContent, 'https://panels.example.ts.net');
  available = true;
  find('retry').handlers.click(); await settle();
  assert.equal(find('update').disabled, false);
  refused = true;
  find('update').handlers.click(); await settle();
  assert.equal(status.querySelector('.problem').textContent, 'Release changed');
  assert.equal(find('update').disabled, false);
  refused = false;
  find('update').handlers.click(); await settle();
  const post = calls.find(call => call.options?.method === 'POST');
  assert.equal(post.path, '/api/updates/install');
  assert.equal(post.options.headers['X-Panels-App-SHA'], 'running-server');
  assert.deepEqual(JSON.parse(post.options.body), { app_sha: 'next-server' });
  assert.match(status.textContent, /Updating the server…/);
  failedAttempt = true; available = false;
  // Reload the page after the accepted update to discover a failed attempt.
  await refreshPage();
  assert.equal(find('update').textContent, 'Try again');
  find('update').handlers.click(); await settle();
  const retry = calls.at(-1);
  assert.equal(retry.path, '/api/updates/attempts/failed-attempt/retry');
  assert.equal(retry.options.headers['X-Panels-App-SHA'], 'running-server');
  assert.deepEqual(JSON.parse(retry.options.body), {});
  // A server with the card supplies the words. The page draws them and keeps its press.
  failedAttempt = false; available = true;
  card = { title: 'Update available', tone: 'settled', detail: null, track: false, warnings: [], machines: [],
    action: { label: 'Update', does: 'install' }, impact: { sentence: 'Your agents keep running', agents: [] } };
  await refreshPage();
  assert.match(status.textContent, /Update available/);
  assert.match(status.textContent, /Your agents keep running/);
  assert.equal(find('update').textContent, 'Update');
  find('update').handlers.click(); await settle();
  assert.equal(calls.at(-1).path, '/api/updates/install');
  supportsDesktopUpdate = true;
  await refreshPage();
  const priorCalls = calls.length;
  find('update').handlers.click(); await settle();
  assert.deepEqual(navigations, ['panels://update/']);
  assert.equal(calls.length, priorCalls);
});
