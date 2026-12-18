/** Private manual proof. This program installs an app only on a disposable hosted Mac. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const [builds, evidence, scenario] = process.argv.slice(2);
if (process.platform !== 'darwin' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
  !builds || !evidence || !['combined', 'mac-only', 'failed-signature', 'quit', 'late', 'quit-late', 'disconnect', 'iphone'].includes(scenario ?? ''))
  throw new Error('Run the signed proof only on the disposable hosted Mac.');

const bundle = '/Applications/Panels.app';
const executable = join(bundle, 'Contents', 'MacOS', 'Panels');
const resources = join(homedir(), 'Library', 'Application Support', 'Panels');
assert(!existsSync(bundle) && !existsSync(resources), 'The proof requires its own app and updater state.');
mkdirSync(evidence, { recursive: true });
const logPath = join(evidence, 'proof.log');
const log = (text: string) => appendFileSync(logPath, `${new Date().toISOString()} ${text.trimEnd()}\n`);
const from = 'a'.repeat(40);
const to = 'c'.repeat(40);
const lostReply = scenario === 'quit-late' || scenario === 'disconnect';
const quit = scenario === 'quit' || lostReply;
const late = scenario === 'late' || lostReply;
const combined = scenario === 'combined' || quit || late;
// The owner confirms on the iPhone. The Mac app sends no request and nobody presses on the Mac.
const iphone = scenario === 'iphone';
const archiveName = 'Panels-mac-arm64.zip';

function release(build: 'a' | 'b' | 'c') {
  const dir = join(builds!, `panels-desktop-mac-proof-${build}`);
  const manifest = readFileSync(join(dir, 'latest-mac.yml'), 'utf8');
  const version = manifest.match(/^version:\s*(\S+)/m)?.[1];
  assert(version, 'The signed artifact must have a version.');
  return { manifest, archive: join(dir, archiveName), version };
}

const releases = { a: release('a'), b: release('b'), c: release('c') };
log(`A=${releases.a.version} B=${releases.b.version} C=${releases.c.version}`);
let badRelease: typeof releases.c | undefined;
if (scenario === 'failed-signature') {
  const badFolder = join(builds, 'invalid-c');
  execFileSync('/usr/bin/ditto', ['-x', '-k', releases.c.archive, badFolder]);
  appendFileSync(join(badFolder, 'Panels.app', 'Contents', 'Resources', 'app.asar'), 'invalid signature proof');
  const archive = join(builds, 'bad-c.zip');
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(badFolder, 'Panels.app'), archive]);
  const digest = createHash('sha512');
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  const sha512 = digest.digest('base64');
  const manifest = releases.c.manifest.replace(/sha512: .+/g, `sha512: ${sha512}`)
    .replace(/size: \d+/g, `size: ${statSync(archive).size}`);
  badRelease = { ...releases.c, archive, manifest };
}

let feed = combined || iphone ? releases.a : releases.b;
let stage: 'offered' | 'server' | 'machine' | 'done' = 'offered';
let posts = 0;
let offline = false;
let missedPolls = 0;
const runningVersions = new Set<string>();
const machine = { machine_id: 'proof-machine', name: 'Proof machine', changed: true, target_build_id: 'proof-build' };
const receipt = { attempt_id: 'private-proof-attempt', from_sha: from, to_sha: to, deadline_at: null, interruption: null,
  ...(iphone ? { confirmation: {
    client: { kind: 'ios', device_id: 'proof-iphone', version: 'proof' }, mac: true,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    machines: [{ machine_id: machine.machine_id, target_build_id: machine.target_build_id }], minimum_bridge_version: 3,
  } } : {}) };
const peer = createServer((request, response) => {
  const send = (value: object) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(value));
  };
  switch (new URL(request.url ?? '/', 'http://127.0.0.1').pathname) {
    case '/latest-mac.yml':
      response.setHeader('Cache-Control', 'no-store');
      response.end(feed.manifest);
      break;
    case `/${archiveName}`:
      const sentVersion = feed.version;
      response.once('finish', () => log(`fed ZIP for ${sentVersion}`));
      response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': statSync(feed.archive).size });
      createReadStream(feed.archive).pipe(response);
      break;
    case '/api/meta': {
      const identity = JSON.parse(String(request.headers['x-panels-client'] ?? '{}'));
      if (identity.version && !runningVersions.has(identity.version)) {
        runningVersions.add(identity.version);
        log(`running Mac reported ${identity.version}`);
      }
      send({ app_sha: stage === 'done' || stage === 'machine' ? to : from,
        // A server whose screen package cannot be read leaves the bundled sidebar in place.
        screens: combined || iphone ? { sha256: 'f'.repeat(64) } : undefined,
        compatibility: { desktop_shell: { minimum_bridge_version: 3 } } });
      break;
    }
    case '/api/updates': {
      if (offline) {
        missedPolls++;
        response.writeHead(503).end();
        break;
      }
      const offered = combined && stage === 'offered';
      const finished = stage === 'machine' || stage === 'done';
      send({
        app_sha: finished ? to : from,
        state: offered ? 'available' : stage === 'server' ? 'updating' : 'up_to_date',
        allowed_actions: offered ? ['update'] : [], available: offered ? { app_sha: to } : null,
        attempt: stage === 'offered' ? null : { ...receipt, state: finished ? 'done' : 'installing' },
        machines: finished ? [{ ...machine, attempt_id: receipt.attempt_id, state: stage === 'done' ? 'current' : 'updating',
          build_id: stage === 'done' ? machine.target_build_id : 'old' }] : [],
        available_machines: offered ? [{ ...machine, state: 'available' }] : [],
        writes_admitted: stage !== 'server', interruption: { stops_agents: offered },
        card: offered ? { title: 'Update available', tone: 'settled', warnings: [], machines: [],
          action: { label: 'Update', does: 'install' } } : undefined,
      });
      break;
    }
    case '/api/updates/install': {
      posts++;
      log(`server received install request ${posts}`);
      let body = '';
      request.setEncoding('utf8').on('data', chunk => { body += chunk; }).on('end', () => {
        if (!combined || stage !== 'offered' || JSON.parse(body).app_sha !== to) {
          response.writeHead(409).end('{}');
          return;
        }
        log('server accepted selected release');
        stage = 'server';
        if (lostReply) {
          offline = true;
          if (scenario === 'disconnect') response.destroy();
          else {
            // Hold the partial receipt until the process quits.
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.write('{"attempt":');
          }
        } else send({ attempt: { ...receipt, state: 'installing' } });
      });
      break;
    }
    default: response.writeHead(404).end('{}');
  }
});

async function until(predicate: () => boolean | Promise<boolean>, label: string, timeout = 90_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function installedVersion(): string {
  return execFileSync('/usr/bin/plutil', [
    '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(bundle, 'Contents', 'Info.plist'),
  ], { encoding: 'utf8' }).trim();
}

function processIds(): number[] {
  return execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n')
    .map(line => line.trim().match(/^(\d+)\s+(.*)$/))
    .filter(item => item && (item[2] === executable || item[2]?.startsWith(executable + ' ')))
    .map(item => Number(item![1]));
}

try {
  await new Promise<void>((resolve, reject) => {
    peer.once('error', reject);
    peer.listen(18769, '127.0.0.1', resolve);
  });
  execFileSync('/usr/bin/ditto', ['-x', '-k', releases.a.archive, '/Applications']);
  execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
  assert.equal(installedVersion(), releases.a.version);
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(resources, 'server.json'), JSON.stringify({ address: 'http://127.0.0.1:18769' }));
  function launch() {
    const child = spawn(executable, ['--remote-debugging-port=18770', '--use-mock-keychain',
      '--password-store=basic', '--mute-audio', '-ApplePersistenceIgnoreState', 'YES']);
    log(`launched A with PID ${child.pid}`);
    child.stdout.on('data', value => log(String(value)));
    child.stderr.on('data', value => log(String(value)));
    child.on('exit', (code, signal) => log(`PID ${child.pid} exited with ${code ?? signal}`));
    return child;
  }
  async function connect() {
    await until(() => fetch('http://127.0.0.1:18770/json/version').then(r => r.ok, () => false), 'signed Chromium session');
    const browser = await chromium.connectOverCDP('http://127.0.0.1:18770');
    const context = browser.contexts()[0]!;
    return context.pages()[0] ?? await context.waitForEvent('page');
  }
  let app = launch();
  const output = () => readFileSync(logPath, 'utf8');
  const assertStillA = () => {
    assert.deepEqual(processIds(), [app.pid]);
    assert.equal(installedVersion(), releases.a.version);
    assert(!output().includes('native install requested'));
  };
  let page = await connect();
  async function reopen() {
    const original = app.pid;
    assert(app.kill('SIGTERM'));
    await until(() => processIds().length === 0, 'full exit of A');
    assert.equal(installedVersion(), releases.a.version);
    execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
    const file = readdirSync(resources).find(name => name.startsWith('confirmed-update-') && name.endsWith('.json'));
    assert(file, 'A full quit must leave the confirmation on disk.');
    const saved = JSON.parse(readFileSync(join(resources, file), 'utf8'));
    log(`after exit: ${JSON.stringify(saved)}`);
    assert.equal(saved.step, offline ? 'server' : 'machines');
    assert.equal(saved.failure, null);
    assert.equal(saved.server.receipt, offline ? null : receipt.attempt_id);
    assert.equal(posts, 1);
    const polls = missedPolls;
    app = launch();
    assert.notEqual(app.pid, original);
    page = await connect();
    if (offline) {
      await until(() => missedPolls > polls, 'recovery during the outage');
      await page.locator('[data-update-cover][open]').waitFor();
      await page.screenshot({ path: join(evidence, 'offline.png') });
      const restored = await page.evaluate(() =>
        (window as unknown as { panels: { desktopUpdate(action: 'status'): Promise<unknown> } }).panels.desktopUpdate('status'));
      log(`offline view: ${JSON.stringify(restored)}`);
      const { startedAt: _started, ...shown } = restored as { startedAt?: number };
      assert.deepEqual(shown, { phase: 'running', status: null, step: 'server', serverAnswers: false });
      await page.getByText('Waiting for the server', { exact: true }).waitFor();
      offline = false;
    }
    log(`reopened A after full exit of PID ${original}, new PID ${app.pid}`);
    assertStillA();
  }
  if (combined || iphone) {
    await page.routeWebSocket('**/api/live', socket => {
      socket.onMessage(message => {
        if (JSON.parse(String(message)).op === 'hello')
          socket.send(JSON.stringify({ kind: 'ready', sub: null, seq: 1, data: { heartbeat_ms: 60_000 } }));
      });
    });
  }
  if (iphone) {
    await until(() => output().includes(`Update for version ${releases.a.version} is not available`), 'startup check with no update');
    await page.reload();
    await page.locator('html[data-panels-ready]').waitFor();
    // An unsaved draft in this session. Session storage alone would lose it in the restart.
    await page.evaluate(() => sessionStorage.setItem('panels:composer-draft:owner:chief', 'proof draft before the iPhone update'));
    assertStillA();
    feed = releases.c;
    stage = 'server';
    log(`the iPhone confirmed ${to} and ${feed.version} is published`);
    // While the server and machine update, the Mac app leaves the workspace alone. Two checks pass.
    await delay(35_000);
    assert(page.url().startsWith('panels://app/'), 'The Mac app must wait for the server and machine.');
    assertStillA();
    stage = 'machine';
    log('server completed, machine still updates');
    await delay(20_000);
    assert(page.url().startsWith('panels://app/'), 'The Mac app must wait for the selected machine.');
    stage = 'done';
    log('machine completed selected build');
    await until(() => page.url().startsWith('panels://update/'), 'the Mac app taking the confirmation', 60_000);
    await page.screenshot({ path: join(evidence, 'iphone-adopted.png') });
    // The copy that outlives the session is on disk before the restart.
    const indexed = join(resources, 'IndexedDB');
    const kept = execFileSync('/usr/bin/grep', ['-rl', 'proof draft before the iPhone update', indexed], { encoding: 'utf8' });
    log(`restart copy written: ${kept.trim()}`);
  } else if (combined) {
    await until(() => output().includes(`Update for version ${releases.a.version} is not available`), 'startup check with no update');
  } else {
    await until(() => output().includes(`verified ${releases.b.version}`), 'verified B');
  }
  if (!iphone) {
    assertStillA();
    if (!late) feed = badRelease ?? releases.c;
    log(`offered ${feed.version} while A remained open`);
    await page.reload();
    if (combined) {
      await page.locator('html[data-panels-ready]').waitFor();
      const cachedOffer = await page.evaluate(() =>
        (window as unknown as { panels: { macUpdateAvailable(): Promise<boolean> } }).panels.macUpdateAvailable());
      assert.equal(cachedOffer, false);
    }
    // The sidebar card offers a server update. With no server offer, the shell's own page for an
    // older server offers the Mac update.
    const update = page.getByRole('button', { name: combined ? 'Update Panels' : 'Update', exact: true });
    await update.waitFor({ timeout: 30_000 }).catch(async error => {
      await page.screenshot({ path: join(evidence, 'update-card-missing.png') });
      log(`sidebar status: ${await page.locator('[data-shell-status]').evaluateAll(nodes =>
        nodes.map(node => `${node.getAttribute('aria-hidden') ?? ''}|${(node as HTMLElement).innerText}`).join(' / '))}`);
      throw error;
    });
    await update.click();
    const dialog = page.getByRole('dialog', { name: 'Update Panels?' });
    await dialog.waitFor();
    // The confirm stands over a picture of the workspace that was pressed, so nothing else changed.
    if (combined) assert.equal(await page.locator('img.backdrop').count(), 1, 'the confirm must stand over the pressed screen');
    const restart = dialog.getByText('The Mac app restarts after the update.', { exact: false });
    if (late) assert.equal(await restart.count(), 0);
    else await restart.waitFor();
    await page.screenshot({ path: join(evidence, 'confirmation.png') });
    await dialog.getByRole('button', { name: 'Update', exact: true }).click();
    if (combined) {
      await until(() => stage === 'server', 'server attempt');
      assertStillA();
      // The line under the headline counts from the press and names the step.
      const line = page.locator('[data-update-cover] .now');
      await line.waitFor();
      const said = await line.innerText();
      log(`step line: ${said.replace(/\s+/g, ' ')}`);
      assert.match(said, /\d+:\d\d/);
      await page.screenshot({ path: join(evidence, 'step-line.png') });
      if (scenario === 'disconnect') {
        await until(() => missedPolls > 0 || posts > 1, 'read-only recovery after a lost reply');
        assert.equal(posts, 1, 'the dropped socket must not replay the accepted POST');
      }
      if (lostReply) await reopen();
      stage = 'machine';
      log('server completed, machine still updates');
      await page.getByText('Updating machines', { exact: true }).waitFor();
      if (scenario === 'quit') {
        // A direct second launch bypasses Finder. It must exit before it can
        // recover the same confirmation and compete for the native installer.
        execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
        const duplicate = spawn(executable, ['--use-mock-keychain', '--password-store=basic', '--mute-audio']);
        await until(() => duplicate.exitCode !== null || duplicate.signalCode !== null, 'second process exit');
        assert.equal(duplicate.exitCode, 0);
        assertStillA();
        log('second process exited cleanly while the original kept the machine step');
        await reopen();
      } else await page.reload();
      await page.getByText('Updating machines', { exact: true }).waitFor();
      await page.screenshot({ path: join(evidence, 'machine-progress.png') });
      assertStillA();
      if (late) {
        feed = releases.c;
        log(`offered ${feed.version} after confirmation while the machine was still updating`);
      }
      stage = 'done';
      log('machine completed selected build');
    } else if (badRelease) {
      await page.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 120_000 });
      assertStillA();
      log(`invalid signature kept ${installedVersion()} running and installed`);
      await page.screenshot({ path: join(evidence, 'failed-verification.png') });
      feed = releases.c;
      await page.getByRole('button', { name: 'Try again' }).click();
    }
  }

  await until(() => runningVersions.has(releases.c.version), 'an actual relaunch as C', 150_000);
  // macOS relaunches C with no debugging port, so the screen is the record of its first paint:
  // Updated with C's version, then the workspace with the Updated card.
  for (let shot = 0; shot < 16; shot++) {
    try {
      execFileSync('/usr/sbin/screencapture', ['-x', join(evidence, `relaunch-${String(shot).padStart(2, '0')}.png`)]);
    } catch (error) {
      log(`screen capture failed: ${error instanceof Error ? error.message : String(error)}`);
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 600));
  }
  assert.equal(installedVersion(), releases.c.version);
  assert(!readdirSync(resources).some(name => name.startsWith('confirmed-update-') && name.endsWith('.json')),
    'The installed app must clear the completed confirmation.');
  assert(!runningVersions.has(releases.b.version));
  const relaunch = processIds();
  assert.equal(relaunch.length, 1);
  assert.notEqual(relaunch[0], app.pid);
  assert.equal(posts, combined ? 1 : 0);
  log(`server install requests: ${posts}`);
  assert.deepEqual(output().match(/native install requested for [^\n]+/g),
    [`native install requested for ${releases.c.version}`]);
  assert.deepEqual(output().match(/macOS staged [^\n]+/g), [`macOS staged ${releases.c.version}`]);
  execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', bundle]);
  log(`PASS installed ${installedVersion()} and relaunched once from PID ${app.pid} to ${relaunch[0]}`);
} finally {
  console.log(readFileSync(logPath, 'utf8'));
  for (const pid of processIds()) process.kill(pid, 'SIGTERM');
  peer.close();
  peer.closeAllConnections();
}
