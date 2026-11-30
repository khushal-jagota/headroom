// Does one request block others? Send target on connection A; at the same moment send tiny reads on connection B every 10 ms.
const C = require('./config.cjs'); const https = C.mod;
const A = C.agent(1), B = C.agent(6);
const get = (p, agent) => new Promise((res) => { const t = process.hrtime.bigint(); https.get(C.req(p, { agent, headers: { 'accept-encoding': 'gzip' } }), (r) => { const ttfb = Number(process.hrtime.bigint() - t) / 1e6; r.resume(); r.on('end', () => res(ttfb)); }).on('error', () => res(-1)); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const target = process.argv[2]; const reps = +process.argv[3] || 8;
  for (let i = 0; i < 8; i++) { await get('/api/meta', A); await Promise.all([0, 1, 2, 3, 4, 5].map(() => get('/api/meta', B))); }
  const base = []; for (let i = 0; i < 20; i++) base.push(await get('/api/meta', B)); base.sort((a, b) => a - b); const rtt = base[10];
  const rows = [];
  for (let i = 0; i < reps; i++) { const probes = []; const tp = get(target, A); for (let k = 0; k < 6; k++) { probes.push(get('/api/meta', B)); await sleep(10); } const t = await tp; const p = await Promise.all(probes); rows.push([Math.round(t - rtt), Math.round(Math.max(...p) - rtt)]); await sleep(300); }
  console.log(target.slice(0, 60), 'rtt', Math.round(rtt), '[target server ms, worst delay of a tiny read sent at the same time]', JSON.stringify(rows));
})();
