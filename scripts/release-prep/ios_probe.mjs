// Drive private live and candidate servers with iPhone requests on fresh databases.
// BELOW_FLOOR_BUILD defaults to INSTALLED_BUILD - 1. Set it explicitly for a supported build above the floor.
// Set PROBE_NAVIGATION_PROJECTION=8 for the server-owned Review queue and live-socket checks.
// Set PROBE_COMPATIBILITY_BUILDS and PROBE_EXPECTED_FLOOR to assert a build matrix on that server.
// Usage: [INSTALLED_BUILD=16 NEXT_BUILD=17] node ios_probe.mjs <base_url> <out.json>
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const [base, out] = process.argv.slice(2);
const INSTALLED = Number(process.env.INSTALLED_BUILD ?? 16);
const NEXT = Number(process.env.NEXT_BUILD ?? 17);
const BELOW = Number(process.env.BELOW_FLOOR_BUILD ?? INSTALLED - 1);
const PROPOSAL_ID_BUILD = 21;
assert.ok(Number.isInteger(BELOW) && BELOW < INSTALLED);
const projection = Number(process.env.PROBE_NAVIGATION_PROJECTION ?? 7);
assert.ok(projection === 7 || projection === 8);
const compatibilityBuilds = process.env.PROBE_COMPATIBILITY_BUILDS?.split(',').map(Number) ?? [];
const expectedFloor = Number(process.env.PROBE_EXPECTED_FLOOR);
if (compatibilityBuilds.length) {
  assert.equal(projection, 8);
  assert.ok(Number.isInteger(expectedFloor) && expectedFloor > 0);
  assert.ok(compatibilityBuilds.every((build) => Number.isInteger(build) && build > 0));
}
const utcDay = (timestamp) => new Date(timestamp).toISOString().slice(0, 10);
const now = Date.now();
const device = randomUUID();
const identity = (build) => ({ kind: 'ios', device_id: device, version: String(build), build });
const native = (build) => ({
  'X-Panels-iOS-Build': String(build),
  'X-Panels-Client': JSON.stringify(identity(build)),
});
const results = [];
const record = (name, value) => {
  results.push({ name, ...value });
  return value;
};

async function call(method, path, { build = null, body, query } = {}) {
  const url = new URL(path, base);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
  const headers = { ...(build === null ? {} : native(build)) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, json, text };
}

/** Recursive key shape, so base and candidate can be compared without volatile values. */
function shape(value) {
  if (Array.isArray(value)) return value.length ? [shape(value[0])] : [];
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, shape(value[k])]));
  return value === null ? 'null' : typeof value;
}

const view = (sections, version = projection) =>
  JSON.stringify({
    projection_version: version,
    scope_generation: 0,
    locale: 'en-US',
    selected: null,
    selected_conversation_id: null,
    ...(version === 7 ? { review_conversation_ids: [], review_skipped_keys: [], review_priority_keys: [] } : {}),
    windows: sections,
  });
const window = (section, owner = null) => ({
  section,
  owner,
  group: 'all',
  child_filter: 'all',
  anchor: null,
  direction: 'after',
  limit: 30,
});
const send = (text, conversation_id = null) => ({
  ...(conversation_id === null ? {} : { conversation_id }),
  content: [{ piece: 'text', text }],
  sender_label: 'You',
  mode: 'steer',
  sender_message_id: randomUUID().toLowerCase(),
  sent_at_unix_milliseconds: Date.now(),
});

// Setup as a headerless local owner (not a native request).
const project = (await call('POST', '/api/projects', { body: { name: 'Native probe' } })).json;
const manager = (await call('POST', '/api/managers', { body: { title: 'Probe Manager', project_id: project.id } })).json;
const ticket = (
  await call('POST', '/api/tickets', {
    body: {
      title: 'Probe Ticket',
      worker_type: 'coding',
      project_id: project.id,
      brief: 'Agreed brief.',
      manager: { kind: 'manager', id: manager.id },
    },
  })
).json;
const remote = process.env.PROBE_REMOTE_MACHINE;
if (remote) {
  const created = await call('POST', '/api/tickets', {
    body: {
      title: 'Probe remote Ticket',
      worker_type: 'coding',
      project_id: project.id,
      brief: 'Agreed remote brief.',
      manager: { kind: 'manager', id: manager.id },
      machine_id: remote,
    },
  });
  assert.equal(created.status, 200, created.text);
  const id = created.json.id;
  const workspace = await call('GET', `/api/tickets/${id}/workspace`, { build: INSTALLED });
  const nav = await call('GET', '/api/navigation/view/snapshot', {
    build: INSTALLED,
    query: { view: view([window('children', { kind: 'manager', id: manager.id })]) },
  });
  const item = nav.json?.content?.records?.find((row) => row.id === id);
  record('remote_ticket:locale', {
    status: workspace.status,
    workspace: workspace.json?.locale ?? null,
    navigation_status: nav.status,
    navigation: item?.value?.locale ?? null,
  });
}

// Native reads at the installed build.
const reads = {
  meta: ['/api/meta'],
  managers: ['/api/managers', { detail: 'summary', limit: '30', offset: '0', settled: 'false' }],
  tickets: ['/api/tickets', { detail: 'summary', limit: '30', offset: '0', is_backlogged: 'false' }],
  ticket_workspace: [`/api/tickets/${ticket.id}/workspace`],
  manager_workspace: [`/api/managers/${manager.id}/workspace`],
  chief_start_values: ['/api/chief/conversation/start-values'],
  manager_start_values: [`/api/managers/${manager.id}/conversation/start-values`],
  ticket_start_values: [`/api/tickets/${ticket.id}/conversation/start-values`],
  navigation_snapshot: [
    '/api/navigation/view/snapshot',
    { view: view([
      window('rail_parents'),
      ...(projection === 7 ? [window('review')] : []),
      window('children', { kind: 'chief', id: 'chief' }),
    ]) },
  ],
  executor_health: ['/api/executor/health'],
  updates: ['/api/updates'],
  machines: ['/api/machines'],
  notification_settings: ['/api/notifications/settings'],
  ...(projection === 8 ? {
    review_queue: ['/api/review/queue'],
    usage_accounts: ['/api/conversation/usage/accounts'],
    usage_summary: ['/api/conversation/usage/summary', {
      sinceDay: utcDay(now - 6 * 86400_000), untilDay: utcDay(now), timeZone: 'UTC', resolution: 'day',
    }],
  } : {}),
};
for (const [name, [path, query]] of Object.entries(reads)) {
  const r = await call('GET', path, { build: INSTALLED, query });
  record(`read:${name}`, { status: r.status, shape: shape(r.json) });
  if (name === 'meta' && compatibilityBuilds.length) {
    const minimumBuild = r.json?.compatibility?.ios?.minimum_build;
    assert.equal(minimumBuild, expectedFloor);
    record('compatibility:floor', { minimum_build: minimumBuild });
  }
  if (name === 'usage_accounts') {
    const account = r.json?.accounts?.find((entry) => entry.account_label === 'Probe allowance');
    const allowance = account?.windows?.[0];
    if (allowance)
      record('usage:sample', {
        status: r.status,
        used_percent: allowance.used_percent,
        remaining_percent: allowance.remaining_percent ?? null,
      });
  }
}

// One action per owner: the installed build send bodies (with sender_message_id, snake_case).
const sends = {
  chief: '/api/chief/conversation/send',
  manager: `/api/managers/${manager.id}/conversation/send`,
  ticket: `/api/tickets/${ticket.id}/conversation/send`,
};
const conversations = {};
for (const [owner, path] of Object.entries(sends)) {
  const body = send(`Hello ${owner} from the installed build`);
  const r = await call('POST', path, { build: INSTALLED, body });
  conversations[owner] = { id: r.json?.conversation_id ?? null, sender_message_id: body.sender_message_id };
  record(`send:${owner}`, { status: r.status, fate: r.json?.fate ?? null, shape: shape(r.json) });
}

// Conversation output: detail, view snapshot, receipts, tail on connect and reconnect.
for (const [owner, { id, sender_message_id }] of Object.entries(conversations)) {
  if (!id) continue;
  const receiptsPath = `/api/conversation/conversations/${id}/view/receipts`;
  const receiptQuery = { message_ids: JSON.stringify([sender_message_id]) };
  // Send returns at acceptance. Compare completed records after the scripted prompt arrives.
  const deadline = Date.now() + 5000;
  let receipts;
  do {
    receipts = await call('GET', receiptsPath, { build: INSTALLED, query: receiptQuery });
    if (receipts.status !== 200 || receipts.json?.receipts?.some((receipt) => receipt.fate === 'prompt'))
      break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  const detail = await call('GET', `/api/conversation/conversations/${id}`, { build: INSTALLED });
  record(`conversation:${owner}:detail`, {
    status: detail.status,
    held_prompts: detail.json?.held_prompts?.length ?? null,
    machine_id_present: typeof detail.json?.machine_id === 'string',
    machine_id: detail.json?.machine_id ?? null,
    shape: shape(detail.json),
  });
  const snapshot = await call('GET', `/api/conversation/conversations/${id}/view`, {
    build: INSTALLED,
    query: { lens: 'focus', transcript: 'true' },
  });
  record(`conversation:${owner}:view`, { status: snapshot.status, shape: shape(snapshot.json) });
  record(`conversation:${owner}:receipts`, {
    status: receipts.status,
    fates: receipts.json?.receipts?.map((r) => r.fate) ?? null,
    shape: shape(receipts.json),
  });
}

// Build 21 selects the decision contract from the server's pending proposal.
function approveBrief(proposal, useServerContract) {
  const proposalID = proposal.proposal_id ?? proposal.revision;
  assert.ok(Number.isInteger(proposalID) && proposalID > 0);
  return {
    decision: 'approve',
    [useServerContract && proposal.proposal_id !== undefined ? 'proposal_id' : 'expected_proposal_revision']: proposalID,
    field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { id: 'owner', kind: 'owner' },
  };
}
const originalWorkspace = (await call('GET', `/api/tickets/${ticket.id}/workspace`)).json;
const decision = approveBrief(originalWorkspace.pending_proposal, INSTALLED >= PROPOSAL_ID_BUILD);
const op12 = randomUUID().toLowerCase();
const d12 = await call('POST', `/api/tickets/${ticket.id}/decision-operations/${op12}`, { build: BELOW, body: decision });
record('below_floor:decision', { status: d12.status, code: d12.json?.error?.code ?? null });
const pending12 = (await call('GET', `/api/tickets/${ticket.id}/workspace`, { build: INSTALLED })).json;
record('below_floor:decision_did_not_execute', { stage: pending12?.stage, pending_revision: pending12?.pending_proposal?.proposal_id ?? pending12?.pending_proposal?.revision ?? null });
const op13 = randomUUID().toLowerCase();
const d13 = await call('POST', `/api/tickets/${ticket.id}/decision-operations/${op13}`, { build: INSTALLED, body: decision });
record('decision:approve', { status: d13.status, receipt_contract: d13.json?.receipt_contract ?? null, outcome: d13.json?.receipt?.outcome ?? null, shape: shape(d13.json) });
const lookup = await call('GET', `/api/tickets/${ticket.id}/decision-operations/${op13}`, { build: INSTALLED });
record('decision:lookup', { status: lookup.status, shape: shape(lookup.json) });
const approved = (await call('GET', `/api/tickets/${ticket.id}/workspace`, { build: INSTALLED })).json;
record('decision:after', { stage: approved?.stage, ticket_status: approved?.ticket_status, approvals: approved?.field_approvals?.brief ?? null });

// Unsupported build below the floor: reads and an action are refused before they run.
const before = await call('GET', `/api/conversation/conversations/${conversations.chief.id}`, { build: INSTALLED });
const r12read = await call('GET', '/api/tickets', { build: BELOW, query: { detail: 'summary', limit: '30', offset: '0' } });
record('below_floor:read', { status: r12read.status, code: r12read.json?.error?.code ?? null });
const r12send = await call('POST', sends.chief, { build: BELOW, body: send('Must not run', conversations.chief.id) });
record('below_floor:send', { status: r12send.status, code: r12send.json?.error?.code ?? null });
const after = await call('GET', `/api/conversation/conversations/${conversations.chief.id}`, { build: INSTALLED });
record('below_floor:send_did_not_execute', {
  latest_sequence_before: before.json?.latest_sequence ?? null,
  latest_sequence_after: after.json?.latest_sequence ?? null,
  held_before: before.json?.held_prompts?.length ?? null,
  held_after: after.json?.held_prompts?.length ?? null,
});


// Update screen: machine rows decode state and detail as free strings.
const updates=await call('GET','/api/updates',{build:INSTALLED});
record('updates:values',{status:updates.status,state:updates.json?.state??null,machine_states:(updates.json?.machines??[]).map((m)=>m.state)});

// Installed VideoUploadAPI reserve/status/cancel and optional transfer of a synthetic movie.
const video = process.env.PROBE_VIDEO_FILE && readFileSync(process.env.PROBE_VIDEO_FILE);
const reservation = await call('POST', '/api/conversation/video-uploads', {
  build: INSTALLED,
  body: {
    destination: { kind: 'chief', id: 'chief', expected_conversation_id: conversations.chief.id },
    filename: 'native-probe.mov',
    byte_count: video ? video.length : 32,
  },
});
record('video:reserve', { status: reservation.status, shape: shape(reservation.json) });
if (reservation.json?.upload_id) {
  const path = '/api/conversation/video-uploads/' + reservation.json.upload_id;
  const status = await call('GET', path, { build: INSTALLED });
  record('video:status', { status: status.status, shape: shape(status.json) });
  if (video) {
    const response = await fetch(base + path + '/bytes', {
      method: 'PUT',
      headers: { ...native(INSTALLED), 'Content-Type': 'application/octet-stream' },
      body: video,
    });
    const body = await response.json();
    record('video:transfer', { status: response.status, state: body.state ?? null, shape: shape(body) });
  }
  const cancel = await call('DELETE', path, { build: INSTALLED });
  record('video:cancel', { status: cancel.status, shape: shape(cancel.json) });
}

// The next build (Live Activity and the Review read fix). Its Chief send carries owner_read_through_sequence 0
// and no conversation. Its device and Live Activity routes need the device registered first. The test host
// has no APNs config, so the device route may refuse; a refusal is recorded, not hidden.
const nextSend = { ...send('Hello chief from the next build'), owner_read_through_sequence: 0 };
const ns = await call('POST', sends.chief, { build: NEXT, body: nextSend });
record('next:send_chief_read_zero', { status: ns.status, fate: ns.json?.fate ?? null, shape: shape(ns.json) });
const device_body = { device_token: 'ab'.repeat(32), bundle_id: 'com.khushaljagota.panels', environment: 'development' };
const dev = await call('PUT', '/api/notifications/apns/devices', { build: NEXT, body: device_body });
record('next:apns_device', { status: dev.status, code: dev.json?.error?.code ?? null, shape: shape(dev.json) });
const act = await call('PUT', '/api/notifications/apns/live-activity', {
  build: NEXT,
  body: { ...device_body, push_to_start_token: 'cd'.repeat(32), update_token: null },
});
record('next:live_activity_report', { status: act.status, code: act.json?.error?.code ?? null, shape: shape(act.json) });
const ar = await call('GET', '/api/notifications/settings', { build: NEXT });
record('next:notification_settings', { status: ar.status, shape: shape(ar.json) });

if (projection === 8) {
  const legacyView = await call('GET', '/api/navigation/view/snapshot', {
    build: BELOW,
    query: { view: view([window('rail_parents'), window('review')], 7) },
  });
  record('below_floor:legacy_navigation', { status: legacyView.status, code: legacyView.json?.error?.code ?? null });
  const socketUrl = new URL('/api/live', base);
  socketUrl.protocol = 'ws:';
  const probeSocket = (build) => new Promise((resolve) => {
    const ws = new WebSocket(socketUrl);
    const frames = new Set();
    let error = null;
    const timer = setTimeout(() => {
      error = 'timed out';
      ws.close();
    }, 8000);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ op: 'hello', client: identity(build) })));
    ws.addEventListener('message', ({ data }) => {
      const frame = JSON.parse(data);
      frames.add(`${frame.sub ?? 'socket'}:${frame.kind}`);
      if (frame.kind === 'ready') {
        ws.send(JSON.stringify({ op: 'subscribe', id: 'nav', kind: 'navigation',
          params: { view: view([window('rail_parents')]) } }));
        ws.send(JSON.stringify({ op: 'subscribe', id: 'chief', kind: 'conversation_view',
          conversation_id: conversations.chief.id, params: { lens: 'focus', transcript: 'true' } }));
      }
      if (frames.has('nav:snapshot') && frames.has('chief:snapshot')) ws.close(1000);
    });
    ws.addEventListener('error', () => { error = 'socket error'; });
    ws.addEventListener('close', ({ code, reason }) => {
      clearTimeout(timer);
      resolve({ frames: [...frames], close: { code, reason }, error });
    });
  });
  record('below_floor:live', await probeSocket(BELOW));
  record('live:first_connection', await probeSocket(INSTALLED));
  record('live:reconnect', await probeSocket(INSTALLED));

  for (const build of compatibilityBuilds) {
    const supported = build >= expectedFloor;
    const expectedStatus = supported ? 200 : 426;
    const fixture = (await call('POST', '/api/tickets', {
      body: {
        title: `Compatibility build ${build}`,
        brief: 'Check the native decision contract.',
        worker_type: 'coding',
        project_id: project.id,
        manager: { kind: 'chief', id: 'chief' },
      },
    })).json;
    const workspacePath = `/api/tickets/${fixture.id}/workspace`;
    const beforeDecision = (await call('GET', workspacePath)).json;
    const decisionPath = `/api/tickets/${fixture.id}/decision-operations/${randomUUID()}`;
    const decisionBody = approveBrief(beforeDecision.pending_proposal, build >= PROPOSAL_ID_BUILD);
    const message = send(`Compatibility send from build ${build}`, conversations.chief.id);
    const review = await call('GET', '/api/review/queue', { build });
    const workspace = await call('GET', workspacePath, { build });
    const approval = await call('POST', decisionPath, { build, body: decisionBody });
    const ownerSend = await call('POST', sends.chief, { build, body: message });
    const afterDecision = (await call('GET', workspacePath)).json;
    const receipt = (await call('GET', decisionPath)).json?.receipt ?? null;
    const outcome = (await call('GET', `/api/conversation/owner-sends/${message.sender_message_id}`, {
      query: { owner_kind: 'chief', owner_id: 'chief' },
    })).json?.outcome ?? null;
    const socket = await probeSocket(build);
    const reconnect = supported ? await probeSocket(build) : null;
    const resultsByCall = { review, workspace, approval, ownerSend };
    record(`compatibility:build_${build}`, {
      supported,
      requests: Object.fromEntries(Object.entries(resultsByCall).map(([name, result]) => [
        name, { status: result.status, code: result.json?.error?.code ?? null },
      ])),
      decision_key: 'proposal_id' in decisionBody ? 'proposal_id' : 'expected_proposal_revision',
      receipt_outcome: receipt?.outcome ?? null,
      stage_before: beforeDecision.stage,
      stage_after: afterDecision.stage,
      owner_send_fate: ownerSend.json?.fate ?? null,
      recorded_send_outcome: outcome?.outcome ?? null,
      socket,
      reconnect,
    });
    for (const [name, result] of Object.entries(resultsByCall)) {
      assert.equal(result.status, expectedStatus, `build ${build} ${name}: ${result.text}`);
      if (!supported) assert.equal(result.json?.error?.code, 'ios_update_required');
    }
    if (supported) {
      assert.equal(receipt?.outcome, 'applied', `build ${build} decision receipt`);
      assert.equal(afterDecision.stage, 'needs_what_changes');
      assert.ok(outcome, `build ${build} writes an owner-send outcome`);
      for (const connection of [socket, reconnect]) {
        assert.ok(connection.frames.includes('nav:snapshot'));
        assert.ok(connection.frames.includes('chief:snapshot'));
        assert.equal(connection.close.code, 1000);
      }
    } else {
      assert.deepEqual(afterDecision.pending_proposal, beforeDecision.pending_proposal);
      assert.equal(afterDecision.stage, beforeDecision.stage);
      assert.equal(receipt, null);
      assert.equal(outcome, null);
      assert.equal(socket.close.code, 4001);
      assert.deepEqual(socket.frames, []);
    }
  }
}
writeFileSync(out, JSON.stringify(results, null, 2));
for (const r of results)
  console.log(r.name, r.status ?? '', r.fate ?? r.code ?? r.state ?? r.content_type ?? '', r.held_prompts ?? '', r.fates ? JSON.stringify(r.fates) : '');
