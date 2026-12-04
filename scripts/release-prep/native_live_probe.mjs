// The native routes that changed in the "Make Panels fast" release, sent as the iPhone sends them.
//   - Chief and Manager page chart readings: build 16 sends no `part`; build 17 sends `part=0`, then the
//     other parts (ios/Panels/Features/Pages/Networking/PageResources.swift).
//   - The /api/live socket: hello, a navigation view and a conversation view, as LiveSocket.swift sends
//     them, for each build, with and without a permessage-deflate offer (the server compresses only when
//     the client offers it).
// Run it with run_probe_server.mjs against a server from the live commit and one from the candidate.
// Usage: PROBE_CHECKOUT=<checkout with server/node_modules> node native_live_probe.mjs <base_url> <out.json>
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const WebSocket = createRequire(process.env.PROBE_CHECKOUT + '/server/package.json')('ws');
const [base, out] = process.argv.slice(2);
const device = randomUUID();
const identity = (build) => ({ kind: 'ios', device_id: device, version: String(build), build });
const native = (build) => ({ 'X-Panels-iOS-Build': String(build), 'X-Panels-Client': JSON.stringify(identity(build)) });
const results = [];
const record = (name, value) => (results.push({ name, ...value }), value);
async function call(method, path, { build = null, body, query } = {}) {
  const url = new URL(path, base);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
  const headers = { ...(build === null ? {} : native(build)) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: response.status, json };
}
const keys = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort() : null);

// Setup as a headerless local owner.
const project = (await call('POST', '/api/projects', { body: { name: 'Native live probe' } })).json;
const manager = (await call('POST', '/api/managers', { body: { title: 'Probe Manager', project_id: project.id } })).json;
const sent = await call('POST', '/api/chief/conversation/send', {
  body: { content: [{ piece: 'text', text: 'Probe' }], sender_label: 'You', mode: 'steer', sender_message_id: randomUUID(), sent_at_unix_milliseconds: Date.now() },
});
const chief_conversation = sent.json?.conversation_id ?? null;
// A chart on each page, so that a request with `part` has charts to split.
const measure = await call('POST', '/api/measures', { body: { project_id: project.id, name: 'Probe hours', unit: 'h', origin: 'manual',
  kind: 'reading', timezone: 'UTC', period: null, source_id: null, formula: null } });
const page = { kind: 'headroom.page', version: 1, title: 'Probe', summary: '',
  blocks: [{ type: 'chart', id: 'probe_chart', kind: 'line', measure_id: measure.json?.id }] };
const chief_page = await call('PATCH', '/api/chief/page', { body: { page } });
const manager_page = await call('PATCH', `/api/managers/${manager.id}/page`, { body: { page } });
record('setup', { chief_send: sent.status, chief_conversation: chief_conversation !== null, manager: Boolean(manager?.id),
  measure: measure.status, chief_page: chief_page.status, manager_page: manager_page.status,
  page_error: chief_page.status >= 400 ? JSON.stringify(chief_page.json).slice(0, 300) : null });

// Chart readings.
for (const [owner, path] of [['chief', '/api/chief/page/readings'], ['manager', `/api/managers/${manager.id}/page/readings`]]) {
  const plain = await call('GET', path, { build: 16 });
  record(`readings:${owner}:build16`, { status: plain.status, keys: keys(plain.json), code: plain.json?.error?.code ?? null });
  const part0 = await call('GET', path, { build: 17, query: { part: '0' } });
  record(`readings:${owner}:build17_part0`, { status: part0.status, keys: keys(part0.json), parts: part0.json?.parts ?? null, chart_ids: part0.json?.chart_ids ?? null });
  const part1 = await call('GET', path, { build: 17, query: { part: '1' } });
  record(`readings:${owner}:build17_part1`, { status: part1.status, keys: keys(part1.json), parts: part1.json?.parts ?? null, code: part1.json?.error?.code ?? null });
}

// The live socket.
const view = JSON.stringify({ projection_version: 7, scope_generation: 0, locale: 'en-US', selected: null, selected_conversation_id: null,
  review_conversation_ids: [], review_skipped_keys: [], review_priority_keys: [],
  windows: [{ section: 'rail_parents', owner: null, group: 'all', child_filter: 'all', anchor: null, direction: 'after', limit: 30 }] });
const socket = (build, deflate) => new Promise((resolve) => {
  const result = { frames: [], close: null };
  const ws = new WebSocket(new URL('/api/live', base).href.replace('http', 'ws'), { headers: native(build), perMessageDeflate: deflate });
  const finish = () => { clearTimeout(timer); try { ws.terminate(); } catch {} resolve(result); };
  const timer = setTimeout(finish, 6000);
  ws.on('unexpected-response', (_q, res) => { result.http = res.statusCode; finish(); });
  ws.on('error', (e) => { result.error = String(e).slice(0, 200); finish(); });
  ws.on('open', () => {
    result.extensions = ws.extensions || '';
    ws.send(JSON.stringify({ op: 'hello', client: identity(build) }));
    ws.send(JSON.stringify({ op: 'subscribe', id: 'nav', kind: 'navigation', params: { view } }));
    if (chief_conversation)
      ws.send(JSON.stringify({ op: 'subscribe', id: 'chief', kind: 'conversation_view', conversation_id: chief_conversation, params: { lens: 'focus', transcript: 'true' } }));
  });
  ws.on('message', (data) => {
    try { const f = JSON.parse(String(data)); result.frames.push([f.sub, f.kind, f.kind === 'ended' ? f.data : undefined]); } catch { result.frames.push(['?', 'not json']); }
  });
  ws.on('close', (code, reason) => { result.close = { code, reason: String(reason) }; finish(); });
});
for (const [build, deflate] of [[15, true], [16, false], [16, true], [17, true]]) {
  const r = await socket(build, deflate);
  const seen = [...new Set(r.frames.map(([sub, kind]) => `${sub ?? 'socket'}:${kind}`))];
  record(`live:build${build}:${deflate ? 'deflate' : 'plain'}`, { http: r.http ?? 101, extensions: r.extensions ?? null, frame_kinds: seen,
    ended: r.frames.filter(([, kind]) => kind === 'ended').map(([sub, , data]) => [sub, data]), close: r.close, error: r.error ?? null });
}
writeFileSync(out, JSON.stringify(results, null, 2));
for (const r of results) console.log(JSON.stringify(r));
