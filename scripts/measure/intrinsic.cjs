// Time each read alone, one at a time on one kept-alive connection, 5 times. Server time = time to first byte minus the round trip.
const C = require('./config.cjs'); const https = C.mod; const fs = require('fs'); const zlib = require('zlib'); const { execSync } = require('child_process');
const agent = C.agent(1);
const get = (p) => new Promise((res) => { const t = process.hrtime.bigint(); let ttfb = 0, wire = 0; const chunks = []; https.get(C.req(p, { agent, headers: { 'accept-encoding': 'gzip' } }), (r) => { ttfb = Number(process.hrtime.bigint() - t) / 1e6; r.on('data', (c) => { wire += c.length; chunks.push(c); }); r.on('end', () => { let size = wire; try { if (r.headers['content-encoding'] === 'gzip') size = zlib.gunzipSync(Buffer.concat(chunks)).length; } catch {} res({ ttfb, total: Number(process.hrtime.bigint() - t) / 1e6, wire, size, status: r.statusCode }); }); }).on('error', () => res({ ttfb: -1 })); });
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
(async () => {
  const marks = JSON.parse(fs.readFileSync(C.file('urls.json'))); const all = [...new Set(marks.flatMap(([, u]) => u))]; const base = [];
  for (let i = 0; i < 12; i++) base.push((await get('/api/meta')).ttfb); const rtt = med(base.slice(2));
  const out = [];
  for (const u of all) { const r = []; for (let i = 0; i < 5; i++) { r.push(await get(u)); base.push((await get('/api/meta')).ttfb); } out.push({ u, screens: marks.filter(([, l]) => l.includes(u)).map(([n]) => n), server: Math.round(med(r.map(x => x.ttfb)) - rtt), max: Math.round(Math.max(...r.map(x => x.ttfb)) - rtt), size: r[0].size, wire: r[0].wire, status: r[0].status }); }
  out.sort((a, b) => b.server - a.server);
  fs.writeFileSync(C.file('intrinsic.json'), JSON.stringify({ rtt, load: execSync('uptime').toString().trim(), out }));
  const anon = (u) => decodeURIComponent(u).replace(/conv_[a-f0-9]+/g, 'conv_X').replace(/\b(t|si)_[a-z0-9]{6,}/g, '$1_X').replace(/machine_id=[a-f0-9-]+/, 'machine_id=M').slice(0, 95);
  console.log('round trip ms', Math.round(rtt)); for (const o of out) console.log(String(o.server).padStart(5), 'ms', String(o.max).padStart(5), 'max', String(Math.round(o.size / 1024)).padStart(5), 'KB', o.status, anon(o.u), '[' + o.screens.join(',') + ']');
})();
