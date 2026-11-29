import { readFileSync } from 'node:fs';
const KEY = readFileSync(process.env.HOME + '/.config/nango-gmail-spike/secret-key', 'utf8').trim();
const api = async (path, opts = {}) => {
  const r = await fetch('https://api.nango.dev' + path, { ...opts, headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(opts.headers ?? {}) } });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
};
const { body: { connections } } = await api('/connections');
const wren = connections.find((c) => c.tags?.label === 'wren');
const t0 = Date.now();
const s = await api('/sessions', { method: 'POST', body: JSON.stringify({ tenant: { connections: { pinned: [{ integration_id: 'google-mail', connection_id: wren.connection_id }] } }, toolset: { 'google-mail': '*' }, expires_in: '15m' }) });
console.log('create session', s.status, s.status >= 300 ? JSON.stringify(s.body).slice(0, 500) : Object.keys(s.body.data ?? {}));
if (s.status >= 300) process.exit(0);
const { mcp_url, session_token, session_id, expires_at } = s.body.data;
console.log('expires_at', expires_at, 'create ms', Date.now() - t0);
const mcp = async (id, method, params) => {
  const r = await fetch(mcp_url, { method: 'POST', headers: { Authorization: `Bearer ${session_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  const t = await r.text();
  const line = t.split('\n').find((l) => l.startsWith('data:'));
  return { status: r.status, sid: r.headers.get('mcp-session-id'), json: JSON.parse(line ? line.slice(5) : t) };
};
const init = await mcp(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'spike', version: '0' } });
console.log('initialize', init.status, init.json.result?.serverInfo);
const list = await mcp(2, 'tools/list', {});
const tools = list.json.result?.tools ?? [];
console.log('tools/list', list.status, tools.length, tools.map((t) => t.name).slice(0, 40).join(', '));
const desc = (n) => JSON.stringify(tools.find((t) => t.name === n)?.inputSchema ?? {}).slice(0, 400);
console.log('search schema', desc('nango_tool_search'));
console.log('execute schema', desc('nango_execute'));
const srch = await mcp(3, 'tools/call', { name: 'nango_tool_search', arguments: { queries: ['list labels'], goal: 'count the mailbox labels' } });
const st = JSON.stringify(srch.json.result ?? srch.json.error);
console.log('search', srch.status, st.slice(0, 900));
const t1 = Date.now();
const ex = await mcp(4, 'tools/call', { name: 'nango_execute', arguments: { tool: 'google-mail__list-labels', input: {}, goal: 'count the mailbox labels', intent: 'count the mailbox labels' } });
const er = ex.json.result ?? ex.json.error;
const txt = er?.content?.[0]?.text ?? JSON.stringify(er);
let count = null; try { const j = JSON.parse(txt); count = (j.labels ?? j.data ?? j.records ?? j.items ?? []).length; } catch {}
console.log('execute', ex.status, 'isError', er?.isError ?? null, 'ms', Date.now() - t1, 'label count', count, er?.isError ? txt.slice(0, 400) : '');
const end = await api(`/sessions/${session_id}`, { method: 'DELETE' });
console.log('delete session', end.status);
