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

const settle = async () => { for (let index = 0; index < 5; index++) await new Promise(setImmediate); };

function nativeHarness() {
  const Module = require('node:module');
  const indexPath = join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/index.js');
  const originalLoad = Module._load;
  const candidates = [];
  const requests = [];
  const prompts = [];
  let restartCount = 0;
  let active = false;
  let floor = 1;
  let release = { version: '0.0.2', bridgeVersion: 1 };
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
          async latest() { return release; }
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
    updater = startShellUpdates(() => 'https://private-test.example', () => active, () => {});
  } finally {
    Module._load = originalLoad;
  }
  return {
    updater, candidates, requests, prompts,
    releases(version, bridgeVersion, fails = false) {
      release = { version, bridgeVersion };
      failVerification = fails;
    },
    activate: () => { active = true; },
    floor: (version) => { floor = version; return updater.requireBridgeVersion(version); },
    restarts: () => restartCount,
  };
}

test('a confirmed Mac install checks again and hands macOS only the verified replacement', async () => {
  const harness = nativeHarness();
  try {
    await settle();
    assert.equal(harness.updater.readyToInstall(), true);
    assert.equal(harness.candidates[0].version, '0.0.2');
    harness.activate();
    harness.releases('0.0.3', 1, true);
    harness.updater.restartToUpdate();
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
  const { desktopUpdateRun } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/run.js'));
  const { UpdateConnectionError } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/contracts.js'));
  const target = { machine_id: 'desk', name: 'Desk', changed: true, state: 'available', target_build_id: 'new' };
  const from = { available: { app_sha: 'new-server' }, app_sha: 'old-server', allowed_actions: ['update'], available_machines: [target] };
  const receipt = { attempt_id: 'selected', state: 'preparing', to_sha: 'new-server' };
  const machine = { ...target, attempt_id: 'selected', state: 'updating', build_id: 'old' };
  let status = from;
  let installs = 0;
  const retriedMachines = [];
  const polls = [];
  const run = desktopUpdateRun({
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
    macAvailable: () => true,
    prepareMac: async () => {},
    installMac: async () => { installs++; },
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

test('a Mac-only offer confirms and retries without a server write', async () => {
  const { desktopUpdateRun } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/run.js'));
  let installs = 0;
  const run = desktopUpdateRun({
    server: () => ({
      status: async () => ({ available: null, allowed_actions: [] }),
      install: async () => assert.fail('Mac-only updates do not start a server attempt'),
    }),
    macAvailable: () => true,
    prepareMac: async () => {},
    installMac: async () => { if (++installs === 1) throw new Error('Invalid signature'); },
    changed: () => {},
  });
  await run.loadOffer();
  assert.equal(run.view().withServer, false);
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
