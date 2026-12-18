// Verify Review refresh on the real copy, then use browser-local responses to exercise
// the candidate's next Update offer without installing another release.
// PLAYWRIGHT_FROM=<tests/e2e> node post_update_browser.mjs PORT CANDIDATE_SHA OUT_JSON
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { update_card } from '../../server/environments/updates/logic/card.ts';
import { restrict_to_rehearsal_origin } from './loopback_browser.mjs';

const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM + '/package.json')('playwright');
const [port, sha, out] = process.argv.slice(2);
assert.match(port, /^[1-9]\d{0,4}$/);
assert.ok(Number(port) <= 65535);
assert.notEqual(port, '8767');
const base = `http://127.0.0.1:${port}`;
const current = await fetch(base + '/api/updates').then((response) => response.json());
assert.equal(current.app_sha, sha);
assert.equal(current.attempt?.state, 'done');
const browser = await chromium.launch({ headless: true });
const evidence = { sha, review: {}, update: { fixture: 'browser-only update responses' } };
try {
  const review = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  await restrict_to_rehearsal_origin(review.context(), base);
  let liveChanges = 0;
  review.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/api/live') return;
    socket.on('framereceived', ({ payload }) => {
      try {
        if (JSON.parse(payload).kind === 'change') liveChanges += 1;
      } catch { /* Non-JSON frames do not invalidate Review. */ }
    });
  });
  await review.goto(base + '/#/review');
  await review.locator('[data-deck-item]').first().waitFor({ timeout: 30_000 });
  const queue = await review.request.get(base + '/api/review/queue').then((response) => response.json());
  const entry = queue.entries.find((row) => !row.skipped);
  assert.ok(entry, 'the copied Review queue must contain an unskipped entry');
  const refresh = review.waitForResponse(async (response) => {
    const url = new URL(response.url());
    if (url.pathname !== '/api/resource-body' || url.searchParams.get('key') !== '/api/review/queue' ||
        !response.ok()) return false;
    const { body } = await response.json();
    return body.entries.some((row) => row.id === entry.id && row.skipped);
  }, { timeout: 20_000 });
  const write = review.request.post(base + '/api/review-skips', {
    data: { entries: [{ kind: entry.kind, id: entry.id, marks: entry.skip_mark, at: Date.now(), whole: true }] },
  });
  const [writeResponse, readResponse] = await Promise.all([write, refresh]);
  assert.ok(writeResponse.ok());
  const { body: refreshed } = await readResponse.json();
  assert.ok(liveChanges > 0);
  evidence.review = {
    change_frames: liveChanges, write_status: writeResponse.status(), browser_refresh_status: readResponse.status(),
    counts_before: queue.counts, counts_after: refreshed.counts,
  };
  await review.close();

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  await restrict_to_rehearsal_origin(page.context(), base);
  // Only the browser sees the fictional predecessor. Once the handoff starts,
  // serve the candidate's actual boot revision and keep its live socket intact.
  const source = sha === 'f'.repeat(40) ? 'e'.repeat(40) : 'f'.repeat(40);
  const target = sha;
  const attempt = {
    attempt_id: 'rehearsal-next-offer', from_sha: source, to_sha: target,
    deadline_at: new Date(Date.now() + 120_000).toISOString(),
    detail: null, interruption: null,
  };
  const delayedMachine = {
    machine_id: 'copy-machine', name: 'Copy machine', platform: 'linux', present: true,
    build_id: 'copy-machine-old', request_id: 'first', detail: null,
    attempt_id: attempt.attempt_id, target_build_id: 'copy-machine-next', changed: true,
    state: 'failed', can_retry: true,
  };
  let phase = 'available';
  let installRequests = 0;
  let retryRequests = 0;
  const runningSha = () => phase === 'available' || phase === 'installing' ? source : target;
  // A fulfilled document can lose Chromium's loopback network access. Keep the
  // navigation real. Change only the boot marker before the application module runs.
  await page.addInitScript(({ source, target }) => {
    if (sessionStorage.getItem('rehearsal-replaced') === target) return;
    const observer = new MutationObserver(() => {
      const boot = document.querySelector('meta[name="panels-app-sha"]');
      if (!boot) return;
      observer.disconnect();
      if (boot.content === target) boot.content = source;
    });
    observer.observe(document, { childList: true, subtree: true });
  }, { source, target });
  await page.route(base + '/api/meta', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), app_sha: runningSha() } });
  });
  const updateStatus = () => {
    const running = phase === 'installing';
    const offering = phase === 'available';
    const facts = {
      ...current, app_sha: runningSha(),
      state: offering ? 'available' : running ? 'updating' : 'up_to_date',
      allowed_actions: offering ? ['update'] : [],
      available: offering ? { app_sha: target } : null,
      available_machines: offering ? [{ ...delayedMachine, state: 'available', can_retry: false,
        attempt_id: null, request_id: null }] : [],
      attempt: offering ? null : { ...attempt, state: running ? 'installing' : 'done' },
      deadline_at: running ? attempt.deadline_at : null,
      writes_admitted: !running,
      write_pause_reason: running ? 'update' : null,
      machines: phase === 'done' ? [delayedMachine] : phase === 'retried' ? [{
        ...delayedMachine, state: 'current', changed: false, can_retry: false,
        request_id: 'second', build_id: delayedMachine.target_build_id,
      }] : [],
    };
    return { ...facts, card: update_card(facts) };
  };
  await page.route(base + '/api/updates', (route) => route.fulfill({ json: updateStatus() }));
  // After connection the same read moves onto /api/live. Keep the server's
  // real envelope sequence, replacing only the answer to this fixture read.
  let socketReads = 0;
  await page.routeWebSocket(new URL('/api/live', base.replace('http:', 'ws:')).href, (socket) => {
    const server = socket.connectToServer();
    const pending = new Set();
    socket.onMessage((message) => {
      const request = JSON.parse(String(message));
      if (request.op === 'request' && request.path === '/api/updates') pending.add(request.id);
      server.send(message);
    });
    server.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.kind === 'response' && pending.delete(frame.data.id)) {
        socketReads++;
        frame.data = { id: frame.data.id, status: 200, body: JSON.stringify(updateStatus()) };
        socket.send(JSON.stringify(frame));
      } else socket.send(message);
    });
  });
  await page.route(base + '/api/updates/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'POST' || request.headers()['x-panels-app-sha'] !== runningSha())
      return route.fulfill({ status: 400, json: { detail: 'Unexpected fixture request' } });
    if (path === '/api/updates/install' && request.postDataJSON()?.app_sha === target) {
      installRequests += 1;
      phase = 'installing';
      return route.fulfill({ json: { attempt: { ...attempt, state: 'installing' } } });
    }
    if (path === `/api/updates/attempts/${attempt.attempt_id}/machines/${delayedMachine.machine_id}/retry`) {
      retryRequests += 1;
      phase = 'retried';
      return route.fulfill({ json: { attempt: { ...attempt, state: 'done' } } });
    }
    return route.fulfill({ status: 400, json: { detail: 'Unexpected fixture action' } });
  });
  await page.goto(base + '/#/workspace/chief-of-staff');
  const shell = page.locator('[data-shell-status]').filter({ visible: true });
  const update = shell.getByRole('button', { name: 'Update Panels', exact: true });
  const confirm = page.locator('[data-update-confirm]');
  await update.click({ timeout: 30_000 });
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(installRequests, 0);
  await update.click();
  await confirm.getByRole('button', { name: 'Update', exact: true }).click();
  const cover = page.locator('[data-update-cover][data-update-phase="updating"]');
  await cover.waitFor({ timeout: 20_000 });
  await page.reload();
  await cover.waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('meta[name="panels-app-sha"]').getAttribute('content'), source);
  await page.evaluate((target) => sessionStorage.setItem('rehearsal-replaced', target), target);
  phase = 'done';
  await cover.waitFor({ state: 'hidden', timeout: 20_000 });
  await shell.getByText("Copy machine didn't update").waitFor({ timeout: 20_000 });
  await shell.getByRole('button', { name: "Copy machine didn't update", exact: true }).click();
  await shell.getByText("Copy machine didn't update").waitFor({ state: 'hidden', timeout: 20_000 });
  assert.equal(await page.locator('meta[name="panels-app-sha"]').getAttribute('content'), target);
  assert.equal(installRequests, 1);
  assert.equal(retryRequests, 1);
  evidence.update = {
    ...evidence.update, cancelled_without_install: true, install_requests: installRequests,
    reopened_during_update: true, cover_cleared: true, targeted_retry_requests: retryRequests,
    socket_status_reads: socketReads,
  };
} catch (error) {
  evidence.error = String(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  writeFileSync(out, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
}
