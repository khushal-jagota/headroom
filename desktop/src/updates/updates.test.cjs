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

function loadNativeUpdater(updater, nativeUpdater, host) {
  const Module = require('node:module');
  const indexPath = join(process.env.PANELS_DESKTOP_TEST_BUILD, 'updates/index.js');
  const originalLoad = Module._load;
  Module._load = function(request, parent, ...rest) {
    if (parent?.filename.endsWith('/updates/index.js')) {
      if (request === 'electron') return {
        BrowserWindow: { getAllWindows: () => Array.from({ length: host.windows() }, () => ({})) },
        autoUpdater: nativeUpdater,
        dialog: { showMessageBox: () => new Promise(resolve => host.prompts.push(resolve)) },
      };
      if (request === 'electron-updater') return { autoUpdater: updater };
      if (request === '../bridge_version') return { DESKTOP_BRIDGE_VERSION: 1 };
      if (request === '../server_meta') return { fetchDesktopCompatibility: async () => ({ minimum_bridge_version: host.floor() }) };
      if (request === './feed') return { updateFeed: async () => 'https://private-proof.example/' };
    }
    return originalLoad.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[indexPath];
    return require(indexPath).startShellUpdates;
  } finally { Module._load = originalLoad; }
}

function fakeUpdater() {
  const { EventEmitter } = require('node:events');
  const updater = new EventEmitter();
  const feed = { version: null, bridge: 1, fail: null };
  updater.installed = [];
  updater.downloads = [];
  updater.setFeedURL = () => {};
  updater.quitAndInstall = () => updater.installed.push(updater.autoRunAppAfterInstall);
  updater.checkForUpdates = async () => feed.version === null
    ? { isUpdateAvailable: false }
    : { isUpdateAvailable: true, updateInfo: { version: feed.version, panelsBridgeVersion: feed.bridge } };
  updater.downloadUpdate = async () => {
    updater.downloads.push(feed.version);
    if (feed.fail) { updater.emit('error', feed.fail); throw feed.fail; }
    updater.emit('update-downloaded', { version: feed.version, panelsBridgeVersion: feed.bridge, downloadedFile: '/update.zip' });
    return [];
  };
  return { updater, feed };
}
const settle = async () => { for (let index = 0; index < 5; index++) await new Promise(setImmediate); };

test('an older staged release cannot block the release that a raised bridge floor needs', async () => {
  const { EventEmitter } = require('node:events');
  const prompts = [];
  let floor = 1, windows = 1, now = 0, menuChanges = 0;
  const originalNow = Date.now;
  Date.now = () => now;
  const controllers = [];
  try {
    // First process: 0.0.2 (bridge 1) is staged and verified.
    const first = fakeUpdater();
    const nativeUpdater = new EventEmitter();
    const host = { floor: () => floor, windows: () => windows, prompts };
    first.feed.version = '0.0.2';
    const firstProcess = loadNativeUpdater(first.updater, nativeUpdater, host)(() => 'https://server.example', () => menuChanges++);
    controllers.push(firstProcess);
    await settle();
    assert.equal(firstProcess.readyToInstall(), false, 'electron-updater download alone precedes Squirrel verification');
    nativeUpdater.emit('update-downloaded');
    assert.equal(firstProcess.readyToInstall(), true);
    assert.equal(menuChanges, 1, 'the app menu learns that Restart to Update is available');

    // The incident: 0.0.3 (bridge 2) is published, then the server raises its floor.
    first.feed.version = '0.0.3';
    first.feed.bridge = 2;
    floor = 2;
    now += 6 * 60 * 60 * 1000;
    assert.equal(await firstProcess.requireBridgeVersion(2), false);
    await settle();
    assert.deepEqual(first.updater.downloads, ['0.0.2'], 'Squirrel stages one release per process');
    assert.equal(prompts.length, 1, 'the too-old staged release offers a restart instead of waiting for Cmd+Q');
    prompts[0]({ response: 1 });
    await settle();
    await firstProcess.requireBridgeVersion(2);
    assert.equal(prompts.length, 1, 'Later is respected for a while');
    now += 10 * 60 * 1000;
    await firstProcess.requireBridgeVersion(2);
    assert.equal(prompts.length, 2, 'Later does not hide the restart for the rest of the run');
    prompts[1]({ response: 0 });
    await settle();
    assert.deepEqual(first.updater.installed, [true], 'Restart installs the staged release and relaunches');
    firstProcess.stop();

    // Relaunched process: it fetches 0.0.3 and offers the restart once macOS verifies it.
    const second = fakeUpdater();
    const secondNative = new EventEmitter();
    second.feed.version = '0.0.3';
    second.feed.bridge = 2;
    const secondProcess = loadNativeUpdater(second.updater, secondNative, host)(() => 'https://server.example');
    controllers.push(secondProcess);
    await settle();
    assert.deepEqual(second.updater.downloads, ['0.0.3']);
    assert.equal(prompts.length, 2, 'no restart before Squirrel verifies the new release');
    secondNative.emit('update-downloaded');
    await settle();
    assert.equal(prompts.length, 3);

    floor = 1;
    secondProcess.serverChanged();
    await settle();
    prompts[2]({ response: 0 });
    await settle();
    assert.deepEqual(second.updater.installed, [], 'consent for the previous server cannot restart');

    secondProcess.restartToUpdate();
    assert.deepEqual(second.updater.installed, [true], 'Restart to Update brings the app back');
    const originalSetTimeout = global.setTimeout;
    let automaticInstall;
    try {
      global.setTimeout = callback => { automaticInstall = callback; return { unref() {} }; };
      windows = 0;
      secondProcess.windowChanged();
    } finally { global.setTimeout = originalSetTimeout; }
    automaticInstall();
    assert.deepEqual(second.updater.installed, [true, false], 'windowless installation cannot reopen a window');
  } finally {
    Date.now = originalNow;
    for (const controller of controllers) controller.stop();
  }
});

test('an update that cannot complete says so and can try again', async () => {
  const { EventEmitter } = require('node:events');
  const { updater, feed } = fakeUpdater();
  const nativeUpdater = new EventEmitter();
  const prompts = [];
  const originalWarn = console.warn;
  console.warn = () => {};
  let controller;
  try {
    const startShellUpdates = loadNativeUpdater(updater, nativeUpdater, { floor: () => 2, windows: () => 1, prompts });
    feed.version = '0.0.3';
    feed.bridge = 2;
    feed.fail = new Error('net::ERR_CONTENT_LENGTH_MISMATCH');
    controller = startShellUpdates(() => 'https://server.example');
    await settle();
    assert.equal(prompts.length, 1, 'a failed download is reported while the server needs the update');
    feed.fail = null;
    prompts[0]({ response: 0 });
    await settle();
    assert.deepEqual(updater.downloads, ['0.0.3', '0.0.3'], 'Try Again checks at once');
    nativeUpdater.emit('error', new Error('Code signature did not pass validation'));
    await settle();
    assert.equal(prompts.length, 2, 'a failed signature check is reported');
    assert.equal(controller.readyToInstall(), false);
    prompts[1]({ response: 0 });
    await settle();
    nativeUpdater.emit('update-downloaded');
    await settle();
    assert.equal(prompts.length, 3);
    prompts[2]({ response: 0 });
    await settle();
    assert.deepEqual(updater.installed, [true]);
  } finally {
    console.warn = originalWarn;
    controller?.stop();
  }
});

test('a failed background download handles both the updater error event and its rejected download promise', async () => {
  const { EventEmitter } = require('node:events');
  const updater = new EventEmitter();
  const nativeUpdater = new EventEmitter();
  const failure = new Error('net::ERR_CONTENT_LENGTH_MISMATCH');
  const reported = [];
  const originalWarn = console.warn;
  let installed = 0;
  updater.setFeedURL = () => {};
  updater.quitAndInstall = () => installed++;
  updater.checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.0.2' } });
  updater.downloadUpdate = () => new Promise((_, reject) => setImmediate(() => {
    updater.emit('error', failure);
    reject(failure);
  }));
  const startShellUpdates = loadNativeUpdater(updater, nativeUpdater, { floor: () => 1, windows: () => 1, prompts: [] });
  console.warn = (...args) => reported.push(args);
  const controller = startShellUpdates(() => null);
  try {
    // The download fails after checkForUpdates resolves, as electron-updater does.
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    assert.ok(reported.some(args => args.includes(failure)), 'the failure reaches the existing native error report');
    assert.equal(installed, 0, 'a failed background download does not install or quit');
  } finally {
    controller.stop();
    console.warn = originalWarn;
  }
});
