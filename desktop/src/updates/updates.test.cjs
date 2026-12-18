// Compile src into a private TMPDIR folder, then set PANELS_DESKTOP_TEST_BUILD to that folder.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { join } = require('node:path');
const { desktopRelease, newestDesktopRelease } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/logic.js'));
const { windowlessInstall } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/lifecycle.js'));

test('desktop release selection ignores server releases, drafts, and prereleases regardless of listing order', () => {
  const candidates = [
    ['desktop-v0.0.9', false, false], ['release-99999', false, false],
    ['desktop-v0.0.12', true, false], ['desktop-v0.0.11', false, true],
    ['desktop-v0.0.10', false, false], ['desktop-v0.0.8', false, false],
  ].map(args => desktopRelease(...args)).filter(Boolean);
  assert.equal(newestDesktopRelease(candidates).tag, 'desktop-v0.0.10');
  assert.equal(newestDesktopRelease([]), null);
});

test('a download needs ten continuous windowless minutes, reopening resets them, and quit cancels installation', () => {
  let now = 0, windows = 1, installed = 0;
  let nextId = 0;
  const timers = new Map();
  const clock = {
    now: () => now,
    schedule: (callback, delay) => { const id = ++nextId; timers.set(id, { at: now + delay, callback }); return id; },
    cancel: id => timers.delete(id),
  };
  function advance(duration) {
    now += duration;
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.callback(); }
  }
  const lifecycle = windowlessInstall(clock, () => windows, () => installed++, 600000);
  lifecycle.windowChanged();
  windows = 0;
  lifecycle.windowChanged();
  advance(600000);
  assert.equal(installed, 0, 'no installation without a verified download');
  windows = 1;
  lifecycle.windowChanged();
  lifecycle.downloaded();
  advance(600000);
  assert.equal(installed, 0, 'a visible window survives a ready update');
  windows = 0;
  lifecycle.windowChanged();
  advance(599999);
  assert.equal(installed, 0);
  windows = 1;
  lifecycle.windowChanged();
  windows = 0;
  lifecycle.windowChanged();
  advance(599999);
  assert.equal(installed, 0, 'reopening resets the full interval');
  advance(1);
  assert.equal(installed, 1);
  lifecycle.downloadPending();
  lifecycle.windowChanged();
  advance(600000);
  assert.equal(installed, 1, 'a new candidate cannot reuse previous verified readiness');
  lifecycle.downloaded();
  lifecycle.stop();
  advance(600000);
  assert.equal(installed, 1, 'quit cancels outstanding timer');
});

function testRun(options) {
  const { desktopUpdateRun } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/run.js'));
  return desktopUpdateRun({
    address: () => 'https://private-test.example',
    ...options,
    store: { save() {}, clear() {}, handled: () => null, markHandled() {}, ...options.store },
  });
}

const settle = async () => { for (let index = 0; index < 5; index++) await new Promise(setImmediate); };

function nativeHarness(runActive, initialRelease = { version: '0.0.2', bridgeVersion: 1 }) {
  const Module = require('node:module');
  const indexPath = join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/index.js');
  const originalLoad = Module._load;
  const candidates = [];
  const requests = [];
  const prompts = [];
  let restartCount = 0;
  let active = false;
  let floor = 1;
  let release = initialRelease;
  let failFeed = false;
  let failVerification = false;
  Module._load = function(request, parent, ...rest) {
    if (parent?.filename === indexPath) {
      if (request === 'electron') return {
        app: { quit: () => {} },
        BrowserWindow: { getAllWindows: () => [{}] },
        autoUpdater: { quitAndInstall: () => restartCount++ },
        dialog: { showMessageBox: () => new Promise(resolve => prompts.push(resolve)) },
      };
      if (request === 'node:fs/promises') return { rm: async () => {} };
      if (request === 'node:fs') return { rmSync: () => {} };
      if (request === '../bridge_version') return { DESKTOP_BRIDGE_VERSION: 1 };
      if (request === '../server_meta') return {
        fetchDesktopCompatibility: async () => ({ minimum_bridge_version: floor }),
      };
      if (request === './package') return {
        DesktopReleaseSource: class {
          async latest() {
            if (failFeed) throw new Error('Feed unavailable');
            return release;
          }
          async prepare() {
            if (failVerification) throw new Error('Invalid signature');
            candidates.push(release);
            return release;
          }
        },
        prepareNativeInstall: async (candidate) => { requests.push(candidate); },
      };
    }
    return originalLoad.call(this, request, parent, ...rest);
  };
  let updater;
  try {
    delete require.cache[indexPath];
    const { startShellUpdates } = require(indexPath);
    updater = startShellUpdates(() => 'https://private-test.example', runActive ?? (() => active));
  } finally {
    Module._load = originalLoad;
  }
  return {
    updater, candidates, requests, prompts,
    releases(version, bridgeVersion, fails = false) {
      release = { version, bridgeVersion };
      failVerification = fails;
    },
    feedFails: (fails) => { failFeed = fails; },
    activate: () => { active = true; },
    floor: (version) => { floor = version; return updater.requireBridgeVersion(version); },
    restarts: () => restartCount,
  };
}

test('a confirmed Mac install checks again and hands macOS only the verified replacement', async () => {
  const harness = nativeHarness();
  try {
    await settle();
    assert.equal(harness.candidates[0].version, '0.0.2');
    harness.activate();
    harness.releases('0.0.3', 1, true);
    assert.equal(harness.updater.interceptQuit(), false);
    await assert.rejects(harness.updater.installForUpdate(), /could not download or verify/);
    assert.deepEqual(harness.requests, []);
    assert.equal(harness.restarts(), 0);
    assert.equal(harness.updater.interceptQuit(), false);
    harness.releases('0.0.3', 1);
    await harness.updater.installForUpdate();
    assert.strictEqual(harness.requests[0], harness.candidates[1]);
    assert.equal(harness.requests[0].version, '0.0.3');
    assert.equal(harness.restarts(), 1);
  } finally {
    harness.updater.stop();
  }
});

test('a compatibility prompt cannot install a candidate below the current bridge floor', async () => {
  const harness = nativeHarness();
  try {
    await settle();
    assert.equal(await harness.floor(2), false);
    assert.equal(harness.prompts.length, 1);
    harness.releases('0.0.3', 2);
    harness.prompts[0]({ response: 0 }); // Try Again
    await settle();
    assert.equal(harness.prompts.length, 2);
    assert.deepEqual(harness.requests, []);
    harness.prompts[1]({ response: 0 }); // Restart Panels
    await settle();
    assert.deepEqual(harness.requests.map(candidate => candidate.version), ['0.0.3']);
    assert.equal(harness.restarts(), 1);
  } finally {
    harness.updater.stop();
  }
});

test('one confirmed run waits for its server and selected machine, including across screen reload', async () => {
  const { UpdateConnectionError } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const target = { machine_id: 'desk', name: 'Desk', changed: true, state: 'available', target_build_id: 'new' };
  const from = { available: { app_sha: 'new-server' }, app_sha: 'old-server', allowed_actions: ['update'], available_machines: [target] };
  const receipt = { attempt_id: 'selected', from_sha: 'old-server', deadline_at: null, state: 'preparing', to_sha: 'new-server' };
  const machine = { ...target, attempt_id: 'selected', state: 'updating', build_id: 'old' };
  let status = from;
  let installs = 0;
  const retriedMachines = [];
  const polls = [];
  const run = testRun({
    server: () => ({
      status: async () => status,
      install: async (offer) => {
        assert.strictEqual(offer, from);
        status = { ...from, attempt: receipt, writes_admitted: false };
        throw new UpdateConnectionError('The accepted reply was lost.');
      },
      retryMachine: async (row) => {
        retriedMachines.push(row);
        status = { ...status, machines: [machine] };
      },
    }),
    checkMac: async () => true,
    installMac: async () => { installs++; return true; },
    changed: () => {},
    delay: () => new Promise(resolve => polls.push(resolve)),
  });
  async function nextPoll() { polls.shift()(); await settle(); }
  await run.loadOffer();
  assert.equal(run.view().phase, 'offer');
  run.confirm();
  await settle();
  assert.equal(run.view().step, 'server');
  status = {
    ...status, writes_admitted: true, app_sha: 'new-server',
    attempt: { ...receipt, state: 'done' },
    machines: [{ ...machine, attempt_id: 'other', state: 'current', build_id: 'new' }],
  };
  await nextPoll();
  assert.equal(run.view().step, 'machines');
  assert.equal(installs, 0, 'another attempt cannot satisfy the selected machine');
  await run.loadOffer(); // A new document asks for its initial state again.
  assert.equal(run.view().step, 'machines');
  const failed = { ...machine, state: 'failed', can_retry: true };
  status = { ...status, machines: [failed] };
  await nextPoll();
  assert.equal(run.view().phase, 'failed');
  assert.equal(installs, 0);
  run.retry();
  await settle();
  assert.deepEqual(retriedMachines, [failed]);
  status = { ...status, machines: [{ ...machine, state: 'current', build_id: 'new' }] };
  await nextPoll();
  assert.equal(installs, 1);
  run.stop();
});

test('initial checks require success for no update and confirmation for a recovered Mac offer', async () => {
  const { UpdateConnectionError } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  let server = { status: async () => ({ state: 'check_unavailable', available: null }) };
  let checkMac = async () => false;
  let installs = 0;
  const run = testRun({
    server: () => server, checkMac: () => checkMac(), changed: () => {},
    installMac: async () => { installs++; return true; },
  });
  await run.loadOffer();
  assert.equal(run.view().phase, 'check_issue');
  assert.match(run.view().detail, /server could not check/i);
  assert.equal(run.view().retry, false);

  server = { status: async () => { throw new UpdateConnectionError(); } };
  await run.loadOffer();
  assert.match(run.view().detail, /reach.*server/i);

  server = null;
  await run.loadOffer();
  assert.equal(run.view().phase, 'unavailable');
  server = { status: async () => ({ state: 'up_to_date', available: null }) };
  await run.loadOffer();
  assert.equal(run.view().phase, 'unavailable');

  checkMac = async () => { throw new Error('Feed unavailable'); };
  await run.loadOffer();
  assert.equal(run.view().phase, 'check_issue');
  checkMac = async () => true;
  await run.retry();
  assert.equal(run.view().phase, 'offer');
  assert.equal(installs, 0);
  run.confirm();
  assert.equal(installs, 1);
  run.stop();
});

test('a Mac-only offer confirms and retries without a server write', async () => {
  let installs = 0;
  const run = testRun({
    server: () => ({
      status: async () => ({ state: 'check_unavailable', available: null, allowed_actions: [] }),
      install: async () => assert.fail('Mac-only updates do not start a server attempt'),
    }),
    checkMac: async () => true,
    installMac: async () => {
      if (++installs === 1) throw new Error('Invalid signature');
      return true;
    },
    changed: () => {},
  });
  await run.loadOffer();
  assert.equal(run.view().withServer, false);
  assert.match(run.view().warning, /server could not check/i);
  run.confirm();
  await settle();
  assert.equal(run.view().phase, 'failed');
  assert.equal(run.view().retry, true);
  run.retry();
  await settle();
  assert.equal(run.view().step, 'mac');
  assert.equal(installs, 2);
  run.stop();
});

test('Try again from the card confirms on the update page and retries only the failed attempt', async () => {
  const failed = { attempt_id: 'failed', from_sha: 'old', to_sha: 'next', state: 'failed', deadline_at: null };
  const replacement = { ...failed, attempt_id: 'replacement', state: 'done' };
  let status = { state: 'failed', app_sha: 'old', writes_admitted: true, allowed_actions: ['retry'], available: null, attempt: failed, machines: [] };
  const retried = [];
  let installs = 0;
  const run = testRun({
    server: () => ({
      status: async () => status,
      install: async () => assert.fail('a retry does not install a new offer'),
      retry: async prior => {
        retried.push(prior.attempt_id);
        status = { ...status, state: 'up_to_date', app_sha: 'next', allowed_actions: [], attempt: replacement };
        return replacement;
      },
    }),
    checkMac: async () => false,
    installMac: async () => { installs++; return false; },
    changed: () => {},
  });
  await run.loadOffer();
  assert.equal(run.view().phase, 'offer');
  assert.equal(run.view().withServer, true);
  assert.equal(run.view().serverRetry, true);
  assert.deepEqual(retried, [], 'opening the page sends nothing');
  run.confirm();
  await settle();
  assert.deepEqual(retried, ['failed']);
  assert.equal(run.view().phase, 'done');
  assert.equal(installs, 1);
  run.stop();
});

test('Update selects the Mac part from a fresh feed check and keeps the server update independent', async (t) => {
  const offer = { available: { app_sha: 'next' }, app_sha: 'old', allowed_actions: ['update'] };
  const receipt = { attempt_id: 'accepted', from_sha: 'old', deadline_at: null, state: 'done', to_sha: 'next' };
  for (const [mac, name] of [
    ['available', 'one Update includes a Mac release published after the last check'],
    ['late', 'the final Mac check includes a release after confirmation'],
    ['current', 'one Update finishes with the server when the Mac app is current'],
    ['check_failed', 'a feed failure allows the server update and retries only the Mac'],
  ]) {
    await t.test(name, async () => {
      let run;
      const harness = nativeHarness(() => run?.current() ?? false, null);
      let status = offer;
      let serverInstalls = 0;
      let statusReads = 0;
      run = testRun({
        server: () => ({
          status: async () => { statusReads++; return status; },
          install: async () => {
            serverInstalls++;
            status = { app_sha: 'next', writes_admitted: true, attempt: receipt, machines: [] };
            return receipt;
          },
        }),
        checkMac: harness.updater.checkForOffer,
        installMac: harness.updater.installForUpdate,
        changed: () => {},
      });
      try {
        await settle();
        assert.equal(harness.updater.available(), false);
        if (mac === 'available') harness.releases('0.0.3', 1);
        if (mac === 'check_failed') harness.feedFails(true);
        await run.loadOffer();
        const warning = mac === 'check_failed' ? 'The Mac app could not check for updates.' : null;
        assert.deepEqual(run.view(), { phase: 'offer', status: offer, withServer: true, mac: mac === 'late' ? 'current' : mac, warning, serverRetry: false });
        assert.equal(serverInstalls, 0);
        run.confirm();
        if (mac === 'late') harness.releases('0.0.3', 1);
        await settle();
        assert.equal(serverInstalls, 1);
        if (mac === 'check_failed') {
          assert.equal(run.view().phase, 'failed');
          assert.match(run.view().detail, /could not download or verify/);
          assert.equal(run.view().retry, true);
          assert.equal(harness.restarts(), 0);
          assert.equal(run.view().status, status);
          const readsAfterServer = statusReads;
          harness.feedFails(false);
          harness.releases('0.0.3', 1);
          run.retry();
          await settle();
          assert.equal(serverInstalls, 1);
          assert.equal(statusReads, readsAfterServer);
        }
        if (mac === 'current') {
          assert.equal(run.view().phase, 'done');
          assert.equal(run.result().attemptId, receipt.attempt_id);
          assert.ok(Number.isFinite(run.result().completedAt));
          assert.equal(harness.restarts(), 0);
        } else {
          assert.deepEqual(harness.requests.map(candidate => candidate.version), ['0.0.3']);
          assert.equal(harness.restarts(), 1);
        }
      } finally {
        run.stop();
        harness.updater.stop();
      }
    });
  }
});

// Use the real atomic files with a fictional Electron userData folder.
function diskStore(t) {
  const { mkdtempSync, rmSync } = require('node:fs');
  const folder = mkdtempSync(join(require('node:os').tmpdir(), 'confirmed-update-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const Module = require('node:module');
  const load = Module._load;
  const build = process.env.PANELS_DESKTOP_TEST_BUILD;
  const json = join(build, 'stored_json.js');
  const store = join(build, 'updates/store.js');
  Module._load = function(request, parent, ...rest) {
    if (parent?.filename === json && request === 'electron') return { app: { getPath: () => folder } };
    return load.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[json];
    delete require.cache[store];
    return require(store).updateStore;
  } finally {
    Module._load = load;
  }
}

const home = 'https://fictional.example';
function savedRun() {
  return {
    version: 1, savedAt: Date.now(), address: home, retryStep: null, step: 'server', macTarget: null, failure: null,
    server: { from: 'old', to: 'next', priorAttempt: 'prior', receipt: 'receipt',
      deadline: null, machines: [{ machine_id: 'desk', target_build_id: 'new' }], minimumBridge: 3 },
  };
}

// Drive the real startup decision and controller with a window that emits only the events under test.
function firstLaunch(t, record) {
  const { EventEmitter } = require('node:events');
  const { openFirstWindow, showWhenReady } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'window_activation.js'));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const run = testRun({
    address: () => home,
    store: { load: () => record },
    server: () => ({ status: () => { events.push('resume'); return new Promise(() => {}); } }),
  });
  run.restore('0.0.1');
  const window = new EventEmitter();
  window.show = () => events.push('show');
  const workspace = Promise.withResolvers();
  let ready;
  const launch = openFirstWindow(run, (url, resume) => {
    events.push(url);
    ready = showWhenReady(window, false, resume);
  }, () => {
    events.push('connect');
    return workspace.promise;
  });
  return {
    events, window, run, ready: () => ready(),
    connected: () => { workspace.resolve('panels://app/'); return launch; },
  };
}

test('a restored step opens before the workspace connects and appears before recovery', async t => {
  const page = firstLaunch(t, { ...savedRun(), step: 'machines' });
  page.window.emit('ready-to-show');
  assert.deepEqual(page.events, ['panels://update/', 'connect']);
  await page.run.loadOffer();
  assert.deepEqual(page.run.view(), { phase: 'running', step: 'machines', status: null, startedAt: page.run.view().startedAt, serverAnswers: false });
  page.ready();
  await page.connected();
  t.mock.timers.runAll();
  assert.deepEqual(page.events, ['panels://update/', 'connect', 'show', 'resume']);
});

test('a silent update page cannot hide the window or stall recovery', t => {
  const page = firstLaunch(t, savedRun());
  t.mock.timers.tick(2_000);
  assert.deepEqual(page.events, ['panels://update/', 'connect', 'show', 'resume']);
  page.ready(); // A late renderer must not start another recovery.
  assert.equal(page.events.length, 4);
});

test('ordinary startup waits for both the workspace and ready-to-show', async t => {
  const page = firstLaunch(t, null);
  assert.deepEqual(page.events, ['connect']);
  await page.connected();
  t.mock.timers.runAll();
  assert.deepEqual(page.events, ['connect', 'panels://app/']);
  page.window.emit('ready-to-show');
  assert.deepEqual(page.events, ['connect', 'panels://app/', 'show']);
});

test('quit before receipt, machine retry and Mac handoff survive separate launches with one install', async t => {
  const store = diskStore(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const expected = savedRun();
  const receipt = { from_sha: 'old', to_sha: 'next', attempt_id: 'receipt', state: 'done', deadline_at: null };
  const machine = { machine_id: 'desk', attempt_id: 'receipt', state: 'failed', can_retry: true, name: 'Desk' };
  let status = {
    app_sha: 'old', attempt: { ...receipt, attempt_id: 'prior' }, allowed_actions: ['update'],
    available: { app_sha: 'next', compatibility: { desktop_shell: { minimum_bridge_version: 3 } } },
    available_machines: [{ ...expected.server.machines[0], changed: true }],
  };
  let posts = 0, retries = 0, handoffs = 0;
  const launch = (version = '0.0.1') => {
    const run = testRun({
      address: () => home, store,
      server: () => ({
        status: async () => status,
        install: async () => {
          posts++;
          assert.deepEqual(store.load(home), { ...expected, server: { ...expected.server, receipt: null } });
          return new Promise(() => {});
        },
        retryMachine: async row => {
          assert.equal(row.machine_id, 'desk');
          retries++;
          status.machines = [{ ...machine, state: 'current', build_id: 'new' }];
        },
      }),
      checkMac: async () => false,
      installMac: async (floor, remember) => {
        assert.equal(floor, 3);
        remember('0.0.10');
        assert.equal(store.load(home).macTarget, '0.0.10');
        handoffs++;
        return true;
      },
      changed: () => {},
    });
    run.restore(version);
    return run;
  };
  let run = launch();
  await run.loadOffer();
  run.confirm();
  run.stop();
  run = launch();
  assert.equal(run.current(), true);
  // A relaunch waits for the server before it names a step.
  assert.deepEqual(run.view(), { phase: 'running', step: 'server', status: null, startedAt: run.view().startedAt, serverAnswers: false });
  status = { app_sha: 'next', writes_admitted: true, attempt: receipt, machines: [machine] };
  run.resume();
  await settle();
  assert.equal(store.load(home).server.receipt, 'receipt');
  assert.equal(store.load(home).retryStep, 'machines');
  run.stop();
  run = launch();
  assert.equal(run.view().phase, 'failed');
  assert.equal(run.view().status, null);
  run.resume();
  await settle();
  assert.equal(retries, 0);
  await run.retry();
  await settle();
  assert.equal(retries, 1);
  assert.equal(handoffs, 1);
  assert.equal(posts, 1);
  run.stop();
  run = launch('0.0.9');
  assert.match(run.view().detail, /0\.0\.9 instead of 0\.0\.10/);
  assert.equal(run.result(), null);
  assert.equal(run.view().retry, true);
  run.stop();
  run = launch('0.0.10');
  assert.deepEqual(run.result(), { attemptId: 'receipt', completedAt: Date.now() });
  assert.equal(run.current(), false);
  assert.equal(store.load(home), null);
});

test('another server never inherits a run and an expired record clears before any request', t => {
  const store = diskStore(t);
  const record = savedRun();
  for (const address of ['https://other.example', home]) {
    if (address === home) record.server.deadline = '2001-01-01T00:00:00Z';
    store.save(record);
    const run = testRun({ store, address: () => address, server: () => assert.fail('unexpected request') });
    run.restore('0.0.1');
    run.resume();
    assert.equal(run.current(), false);
    assert.deepEqual(run.view(), { phase: 'unavailable', status: null });
    assert.deepEqual(store.load(home), address === home ? null : record);
  }
});

test('the first reply from a superseding build clears the cover without an install', async t => {
  const store = diskStore(t);
  store.save(savedRun());
  let reads = 0;
  const run = testRun({
    store, address: () => home, changed: () => {},
    server: () => ({ status: async () => { reads++; return { app_sha: 'newer' }; } }),
  });
  run.restore('0.0.1');
  assert.equal(run.current(), true);
  run.resume();
  await settle();
  assert.equal(reads, 1);
  assert.equal(run.current(), false);
  assert.equal(run.view().phase, 'done');
  assert.equal(store.load(home), null);
});

test('a missing reply cannot trap the user and a previous attempt cannot satisfy the press', async t => {
  const { UpdateConnectionError } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const { UPDATE_WAIT_MS } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/configuration.js'));
  const store = diskStore(t);
  const record = savedRun();
  record.server.receipt = null;
  store.save(record);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let offline = true;
  const run = testRun({
    store, address: () => home, changed: () => {},
    delay: async () => t.mock.timers.tick(UPDATE_WAIT_MS),
    server: () => ({ status: async () => {
      if (offline) throw new UpdateConnectionError('offline');
      return { app_sha: 'next', attempt: { attempt_id: 'prior', from_sha: 'old', to_sha: 'next' } };
    } }),
  });
  run.restore('0.0.1');
  run.resume();
  await settle();
  assert.equal(run.view().detail, 'offline');
  assert.equal(run.view().retry, true);
  offline = false;
  await run.retry();
  await settle();
  assert.match(run.view().detail, /different update attempt/);
  assert.equal(run.dismiss(), true);
  assert.equal(store.load(home), null);
});

test('a lost receipt that already expired clears without a Mac install', async t => {
  const store = diskStore(t);
  const record = savedRun();
  record.server.receipt = null;
  store.save(record);
  const run = testRun({
    store, address: () => home, changed: () => {},
    server: () => ({ status: async () => ({
      app_sha: 'next', writes_admitted: true,
      attempt: { attempt_id: 'receipt', from_sha: 'old', to_sha: 'next', state: 'done', deadline_at: '2001-01-01T00:00:00Z' },
      machines: [{ attempt_id: 'receipt', machine_id: 'desk', state: 'current', build_id: 'new' }],
    }) }),
  });
  run.restore('0.0.1');
  run.resume();
  await settle();
  assert.equal(run.current(), false);
  assert.equal(store.load(home), null);
});

test('a reachable server with a stalled machine offers retry and exit', async t => {
  const { UPDATE_WAIT_MS } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/configuration.js'));
  const store = diskStore(t);
  store.save({ ...savedRun(), step: 'machines' });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const run = testRun({
    store, address: () => home, changed: () => {},
    delay: async () => t.mock.timers.tick(UPDATE_WAIT_MS),
    server: () => ({ status: async () => ({
      app_sha: 'next', writes_admitted: true,
      attempt: { attempt_id: 'receipt', from_sha: 'old', to_sha: 'next', state: 'done', deadline_at: null },
      machines: [{ attempt_id: 'receipt', machine_id: 'desk', state: 'waiting' }],
    }) }),
  });
  run.restore('0.0.1');
  assert.deepEqual(run.view(), { phase: 'running', step: 'machines', status: null, startedAt: run.view().startedAt, serverAnswers: false });
  run.resume();
  await settle();
  assert.match(run.view().detail, /selected machines/);
  assert.equal(run.view().retry, true);
  assert.equal(run.dismiss(), true);
  assert.deepEqual(run.result(), { attemptId: 'receipt', completedAt: null });
});

test('only install uses Node fetch and a disconnect after headers counts as a lost reply', async t => {
  const Module = require('node:module');
  const load = Module._load;
  const path = join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/server.js');
  const { UpdateConnectionError } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const nativeFetch = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, status: 200, json: async () => { throw new TypeError('terminated'); },
  }));
  const electronFetch = t.mock.fn(async () => ({ ok: true, json: async () => ({ app_sha: 'next' }) }));
  Module._load = function(request, parent, ...rest) {
    if (parent?.filename === path && request === 'electron') return { net: { fetch: electronFetch } };
    if (parent?.filename === path && request === '../client_identity') return { desktopIdentityHeaders: () => ({}) };
    return load.call(this, request, parent, ...rest);
  };
  try {
    const api = require(path).desktopUpdateServer(home);
    await assert.rejects(api.install({ app_sha: 'old', available: { app_sha: 'next' } }, new AbortController().signal),
      UpdateConnectionError);
    const signal = new AbortController().signal;
    assert.equal((await api.status(signal)).app_sha, 'next');
    await api.retry({ attempt_id: 'old', from_sha: 'old' }, signal);
    await api.retryMachine({ attempt_id: 'old', machine_id: 'desk' }, signal);
    assert.equal(nativeFetch.mock.callCount(), 1);
    assert.deepEqual(electronFetch.mock.calls.map(call => call.arguments[1].method), ['GET', 'POST', 'POST']);
  } finally {
    Module._load = load;
  }
});

test('a saved server retry survives quit before dispatch and never repeats after acceptance', async t => {
  const store = diskStore(t);
  store.save(savedRun());
  const failed = { attempt_id: 'receipt', from_sha: 'old', to_sha: 'next', state: 'failed', deadline_at: null };
  const replacement = { ...failed, attempt_id: 'replacement', state: 'done' };
  let current = { app_sha: 'old', writes_admitted: true, allowed_actions: ['retry'], attempt: failed };
  let retries = 0, installs = 0, paused = false;
  const launch = () => {
    const run = testRun({
      address: () => home, store, changed: () => {},
      server: () => ({
        status: async () => paused ? new Promise(() => {}) : current,
        install: async () => { installs++; },
        retry: async prior => {
          assert.equal(prior.attempt_id, failed.attempt_id);
          retries++;
          current = { app_sha: 'next', writes_admitted: true, attempt: replacement,
            machines: [{ machine_id: 'desk', attempt_id: 'replacement', state: 'current', build_id: 'new' }] };
          return new Promise(() => {}); // Quit again after acceptance, before receipt.
        },
      }),
      installMac: async () => false,
    });
    run.restore('0.0.1');
    run.resume();
    return run;
  };
  let run = launch();
  await settle();
  assert.equal(run.view().phase, 'failed');
  run.stop();
  run = launch();
  await settle();
  assert.equal(retries, 0, 'a saved failure alone does not authorize retry');
  paused = true;
  await run.retry();
  run.stop();
  assert.equal(store.load(home).server.receipt, null);
  assert.equal(store.load(home).server.priorAttempt, failed.attempt_id);
  assert.equal(retries, 0);
  paused = false;
  run = launch();
  await settle();
  assert.equal(retries, 1);
  run.stop();
  run = launch();
  await settle();
  assert.equal(run.view().phase, 'done');
  assert.equal(retries, 1);
  assert.equal(installs, 0);
  assert.equal(store.load(home), null);
});

test('a confirmation without a receipt expires in one day even if file removal fails', t => {
  const store = diskStore(t);
  const record = savedRun();
  record.server.receipt = null;
  record.savedAt -= 24 * 60 * 60 * 1000;
  store.save(record);
  const warning = t.mock.method(console, 'warn', () => {});
  const blocked = { ...store, clear() { throw new Error('EPERM'); } };
  for (const files of [blocked, store]) {
    const run = testRun({ address: () => home, store: files });
    run.restore('0.0.1');
    run.resume();
    assert.equal(run.current(), false);
    assert.equal(run.view().phase, 'unavailable');
  }
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(store.load(home), null);
});

test('malformed records cannot activate the cover or authorize an install', t => {
  const store = diskStore(t);
  const record = savedRun();
  for (const change of [
    { savedAt: 'yesterday' }, { step: 'unknown' }, { server: null },
    { server: { ...record.server, machines: [null] } },
    { server: { ...record.server, minimumBridge: '3' } },
    { step: 'mac', macTarget: {} }, { failure: { phase: 'running' } },
  ]) {
    store.save({ ...record, ...change });
    const run = testRun({ address: () => home, store });
    run.restore('0.0.1');
    assert.equal(run.current(), false);
    assert.equal(run.view().phase, 'unavailable');
  }
});

// A confirmation from another device, as GET /api/updates carries it on the attempt.
function confirmedAttempt(change = {}, confirmation = {}) {
  return {
    attempt_id: 'from-iphone', from_sha: 'old', to_sha: 'next', state: 'preparing', detail: null, deadline_at: null,
    interruption: null,
    confirmation: {
      client: { kind: 'ios', device_id: 'owner-iphone', version: '0.0.3816' }, mac: true,
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      machines: [{ machine_id: 'desk', target_build_id: 'new' }], minimum_bridge_version: 1, ...confirmation,
    },
    ...change,
  };
}
const deskUpdating = { machine_id: 'desk', name: 'Desk', attempt_id: 'from-iphone', state: 'updating', build_id: 'old', target_build_id: 'new' };
const deskCurrent = { ...deskUpdating, state: 'current', build_id: 'new' };
const serverRunning = (attempt = confirmedAttempt()) =>
  ({ app_sha: 'old', writes_admitted: false, allowed_actions: [], attempt, machines: [deskUpdating] });
const serverFinished = (attempt = confirmedAttempt()) =>
  ({ app_sha: 'next', writes_admitted: true, allowed_actions: [], attempt: { ...attempt, state: 'done' }, machines: [deskCurrent] });

// A Mac app with a real store, a native updater over a fictional feed, and a server that counts installs.
function adoptionHarness(t, { release = { version: '0.0.3', bridgeVersion: 1 } } = {}) {
  const store = diskStore(t);
  let run;
  const native = nativeHarness(() => run?.current() ?? false, release);
  t.after(() => { run?.stop(); native.updater.stop(); });
  const harness = {
    store, native, status: null, serverInstalls: 0, saves: [], polls: [],
    start(server) {
      run = testRun({
        address: () => home, store,
        server: () => server ?? ({
          status: async () => harness.status,
          install: async () => { harness.serverInstalls++; throw new Error('No second install.'); },
          retry: async () => { harness.serverInstalls++; throw new Error('No second install.'); },
        }),
        checkMac: native.updater.checkForOffer,
        installMac: native.updater.installForUpdate,
        changed: () => {},
        delay: () => new Promise(resolve => harness.polls.push(resolve)),
      });
      return run;
    },
    // The screens save the draft. The result says whether they could.
    protect: (saved = true) => async () => { harness.saves.push(saved); return saved; },
    async poll() { harness.polls.shift()?.(); await settle(); },
  };
  harness.start();
  return harness;
}

test('iPhone confirmation updates an open Mac with an unsaved draft', async t => {
  for (const kind of ['ios', 'browser']) {
    await t.test(kind === 'ios' ? 'from the iPhone' : 'from a web browser', async t => {
      const harness = adoptionHarness(t);
      let run = harness.start();
      await settle();
      const attempt = confirmedAttempt({}, { client: { kind, device_id: `owner-${kind}`, version: '1' } });
      // While the server installs, the screens show its progress. The Mac app waits.
      harness.status = serverRunning(attempt);
      assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
      assert.deepEqual(harness.saves, []);
      harness.status = serverFinished(attempt);
      assert.equal(await run.adopt(harness.status, harness.protect()), 'adopted');
      // The draft is saved before anything else changes, and the receipt is the other device's.
      assert.deepEqual(harness.saves, [true]);
      assert.equal(harness.store.load(home).server.receipt, 'from-iphone');
      assert.equal(harness.store.load(home).server.expiresAt, attempt.confirmation.expires_at);
      // The next status read is a duplicate of the same receipt.
      assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
      await settle();
      // Writes reopened and the selected build matches: the feed is read again, then one verified restart.
      assert.deepEqual(harness.native.requests.map(candidate => candidate.version), ['0.0.3']);
      assert.equal(harness.native.restarts(), 1);
      assert.equal(harness.serverInstalls, 0);
      assert.deepEqual(harness.saves, [true]);
      assert.equal(harness.store.load(home).macTarget, '0.0.3');
      // The relaunched app checks its version, opens on Updated and never adopts the attempt again.
      run.stop();
      run = harness.start();
      run.restore('0.0.3');
      assert.ok(Number.isFinite(run.result().completedAt));
      assert.equal(run.result().attemptId, 'from-iphone');
      assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
      assert.equal(harness.native.restarts(), 1);
      assert.deepEqual(harness.saves, [true]);
    });
  }
});

test('a Mac press is never adopted a second time from its own receipt', async t => {
  const harness = adoptionHarness(t);
  const offer = { available: { app_sha: 'next' }, app_sha: 'old', allowed_actions: ['update'], available_machines: [] };
  const attempt = confirmedAttempt({ attempt_id: 'from-this-mac' }, { client: { kind: 'desktop', device_id: 'this-mac', version: '1' }, machines: [] });
  let installs = 0;
  const run = harness.start({
    status: async () => harness.status,
    install: async () => { installs++; harness.status = { ...serverRunning(attempt), machines: [] }; return attempt; },
  });
  harness.status = offer;
  await run.loadOffer();
  run.confirm();
  await settle();
  assert.equal(installs, 1);
  // The receipt is settled for this server from the moment it arrives, not only when the run ends.
  assert.equal(harness.store.handled(home), 'from-this-mac');
  assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
  harness.status = { ...serverFinished(attempt), machines: [] };
  await harness.poll();
  assert.equal(harness.native.restarts(), 1);
  assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
  assert.equal(installs, 1);
  assert.deepEqual(harness.saves, []);
});

test('a Mac that reconnects after the server finished still restarts once, and only for a release', async t => {
  await t.test('a newer Mac release', async t => {
    const harness = adoptionHarness(t);
    const run = harness.start();
    await settle();
    harness.status = serverFinished();
    assert.equal(await run.adopt(harness.status, harness.protect()), 'adopted');
    await settle();
    assert.equal(harness.native.restarts(), 1);
    assert.equal(harness.serverInstalls, 0);
  });
  await t.test('no newer Mac release', async t => {
    const harness = adoptionHarness(t, { release: null });
    const run = harness.start();
    await settle();
    harness.status = serverFinished();
    assert.equal(await run.adopt(harness.status, harness.protect()), 'ignored');
    // Nothing paused the workspace, and the attempt is settled for this server.
    assert.deepEqual(harness.saves, []);
    assert.equal(run.current(), false);
    assert.equal(harness.store.handled(home), 'from-iphone');
  });
});

test('stale, superseded and historical receipts start nothing', async t => {
  const harness = adoptionHarness(t);
  const run = harness.start();
  await settle();
  const past = new Date(Date.now() - 1000).toISOString();
  for (const status of [
    serverRunning({ ...confirmedAttempt(), confirmation: null }),
    serverRunning(confirmedAttempt({}, { expires_at: past })),
    serverRunning(confirmedAttempt({}, { mac: false })),
    serverRunning(confirmedAttempt({ state: 'failed' })),
    { ...serverFinished(), app_sha: 'newer' },
    { ...serverRunning(), app_sha: 'unrelated' },
  ]) assert.equal(await run.adopt(status, harness.protect()), 'ignored');
  assert.deepEqual(harness.saves, []);
  assert.equal(run.current(), false);
  assert.equal(harness.store.load(home), null);
});

test('a failed save keeps the workspace and a later save adopts the same confirmation', async t => {
  const harness = adoptionHarness(t);
  const run = harness.start();
  await settle();
  harness.status = serverFinished();
  assert.equal(await run.adopt(harness.status, harness.protect(false)), 'unprotected');
  assert.equal(run.current(), false);
  assert.equal(harness.store.load(home), null);
  assert.equal(harness.store.handled(home), null);
  assert.equal(await run.adopt(harness.status, harness.protect(true)), 'adopted');
  assert.deepEqual(harness.saves, [false, true]);
});

test('a failed verification stays a Mac retry, and a newer confirmation replaces a failed run', async t => {
  const harness = adoptionHarness(t, { release: null });
  const run = harness.start();
  await settle();
  harness.native.releases('0.0.3', 1, true);
  harness.status = serverFinished();
  assert.equal(await run.adopt(harness.status, harness.protect()), 'adopted');
  await settle();
  assert.equal(run.view().phase, 'failed');
  assert.equal(run.view().mac, true);
  assert.equal(run.view().retry, true);
  assert.equal(harness.native.restarts(), 0);
  harness.native.releases('0.0.3', 1);
  await run.retry();
  await settle();
  assert.equal(harness.native.restarts(), 1);
  assert.equal(harness.serverInstalls, 0);

  // A failed run gives way to a newer confirmation, which the owner pressed on the iPhone.
  const second = adoptionHarness(t, { release: null });
  const failing = second.start();
  await settle();
  second.native.releases('0.0.3', 1, true);
  second.status = serverFinished();
  assert.equal(await failing.adopt(second.status, second.protect()), 'adopted');
  await settle();
  assert.equal(failing.view().phase, 'failed');
  second.native.releases('0.0.4', 1);
  const newer = confirmedAttempt({ attempt_id: 'iphone-later', from_sha: 'next', to_sha: 'newer' });
  second.status = { ...serverFinished(newer), app_sha: 'newer', machines: [{ ...deskCurrent, attempt_id: 'iphone-later' }] };
  assert.equal(await failing.adopt(second.status, second.protect()), 'adopted');
  assert.equal(second.store.load(home).server.receipt, 'iphone-later');
  await settle();
  assert.equal(second.native.restarts(), 1);
  assert.equal(second.serverInstalls, 0);
});

test('a confirmation that changes only the server shows nothing on the Mac', async t => {
  const harness = adoptionHarness(t, { release: null });
  const run = harness.start();
  await settle();
  // Risk: the Mac app took the window while the server installed and then opened on Updated,
  // although no Mac release existed. It waits for the server and the selected machine instead.
  for (const status of [
    serverRunning(),
    { ...serverFinished(), writes_admitted: false },
    { ...serverFinished(), machines: [deskUpdating] },
    { ...serverFinished(), machines: [{ ...deskCurrent, build_id: 'other' }] },
  ]) assert.equal(await run.adopt(status, harness.protect()), 'ignored');
  assert.equal(harness.store.handled(home), null, 'a waiting confirmation stays open for the next check');
  assert.equal(await run.adopt(serverFinished(), harness.protect()), 'ignored');
  assert.deepEqual(harness.saves, []);
  assert.equal(run.current(), false);
  assert.equal(run.view().phase, 'unavailable');
  assert.equal(run.result(), null);
  assert.equal(harness.native.restarts(), 0);
  assert.equal(harness.store.handled(home), 'from-iphone');
});
