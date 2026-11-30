// Replay read-only subscribes on the live socket and time each snapshot. Tests whether the delay depends on frame size and on idle time.
const C = require('./config.cjs'); const fs = require('fs'); const frames = JSON.parse(fs.readFileSync(C.file('wsframes.json')));
const hello = frames.find(f => f.includes('"op":"hello"')); const nav = JSON.parse(frames.filter(f => f.includes('"kind":"navigation"')).at(-1)); const conv = JSON.parse(frames.filter(f => f.includes('"kind":"conversation_view"')).at(-1));
const ws = new WebSocket(C.wsUrl + '/api/live'); let n = 100; const waiters = new Map();
ws.onmessage = (e) => { const j = JSON.parse(e.data); if (j.sub && waiters.has(j.sub) && j.kind === 'snapshot') { waiters.get(j.sub)(e.data.length); waiters.delete(j.sub); } if (j.kind === 'ready') ready(); };
let ready; const isReady = new Promise(r => ready = r); ws.onopen = () => ws.send(hello); ws.onerror = (e) => { console.log('error', e.message); process.exit(1); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function sub(tpl) { const id = 'r' + (n++); const t = performance.now(); const p = new Promise(r => waiters.set(id, r)); ws.send(JSON.stringify({ ...tpl, id })); const len = await Promise.race([p, sleep(8000).then(() => -1)]); const ms = Math.round(performance.now() - t); ws.send(JSON.stringify({ op: 'unsubscribe', id })); return [ms, Math.round(len / 1024)]; }
(async () => { await isReady; const out = { nav_back_to_back: [], nav_after_3s_idle: [], conv_back_to_back: [], conv_after_3s_idle: [] };
  await sub(nav);
  for (let i = 0; i < 6; i++) { out.nav_back_to_back.push(await sub(nav)); await sleep(30); }
  for (let i = 0; i < 5; i++) { await sleep(3000); out.nav_after_3s_idle.push(await sub(nav)); }
  await sub(conv); for (let i = 0; i < 6; i++) { out.conv_back_to_back.push(await sub(conv)); await sleep(30); }
  for (let i = 0; i < 5; i++) { await sleep(3000); out.conv_after_3s_idle.push(await sub(conv)); }
  for (const [k, v] of Object.entries(out)) console.log(k, '[ms, KB]', JSON.stringify(v)); fs.writeFileSync(C.file('wsreplay.json'), JSON.stringify(out)); ws.close(); setTimeout(() => process.exit(0), 300); })();
