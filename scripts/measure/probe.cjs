// Ambient stall probe: read-only GET /api/meta every 250 ms on a kept-alive connection. Usage: node probe.cjs [count=480] [out.json]
const C = require('./config.cjs'); const https = C.mod; const fs = require('fs'); const { execSync } = require('child_process');
const agent = C.agent(1);
const N = +process.argv[2] || 480, out = process.argv[3] || C.file('probe.json'); const rows = []; let i = 0;
const load = C.load;
const start = { at: Date.now(), load: load() };
function one() { const t = process.hrtime.bigint(); const w = Date.now();
  https.get(C.req('/api/meta', { agent }), (res) => { res.resume(); res.on('end', () => { rows.push([w, Number(process.hrtime.bigint() - t) / 1e6]); }); }).on('error', (e) => rows.push([w, -1])); }
const timer = setInterval(() => { if (i++ >= N) { clearInterval(timer); setTimeout(() => { fs.writeFileSync(out, JSON.stringify({ start, end: { at: Date.now(), load: load() }, rows })); process.exit(0); }, 6000); return; } one(); }, 250);
