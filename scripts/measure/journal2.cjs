const fs = require('fs'); const L = fs.readFileSync(process.argv[2] || require('./config.cjs').file('slow.log'), 'utf8').split('\n').filter(l => l.includes('slow_task')).map(l => { try { return { end: new Date(l.slice(0, 25)).getTime(), ...JSON.parse(l.slice(l.indexOf('slow_task') + 10)) }; } catch { return null; } }).filter(Boolean);
const charts = L.filter(x => x.kind === 'http' && x.label === 'GET /api/chief/page/readings').map(x => [x.end - x.ms - 1000, x.end + 1000]);
const overl = (a, b) => charts.some(([s, e]) => a < e && b > s);
const skip = /executor\/commands$|navigation\/view\/events|chief\/page\/readings|update\/prefetch|files\/:stored_file_id|ticket-files/;
const by = {};
for (const x of L) { if (x.kind === 'event_loop_minute') continue; const name = x.kind === 'http' ? x.label : x.kind + ' ' + String(x.label || x.caller).split('/server/')[1]; if (skip.test(name) || /managers\/routes.ts:456/.test(name)) continue;
  const b = (by[name] = by[name] || { n: 0, victim: 0, free: 0, freeMs: 0, freeMax: 0, rows: 0 }); b.n++; if (overl(x.end - x.ms, x.end)) b.victim++; else { b.free++; b.freeMs += x.ms; b.freeMax = Math.max(b.freeMax, x.ms); b.rows = Math.max(b.rows, x.rows || 0); } }
const rows = Object.entries(by).sort((a, b) => b[1].freeMs - a[1].freeMs);
console.log('task | slow lines | of which during a charts read | independent | independent total ms | independent max ms | max rows');
for (const [k, b] of rows.slice(0, 40)) console.log(`${k} | ${b.n} | ${b.victim} | ${b.free} | ${b.freeMs} | ${b.freeMax} | ${b.rows}`);
const tot = rows.reduce((s, [, b]) => ({ n: s.n + b.n, v: s.v + b.victim }), { n: 0, v: 0 }); console.log('all other slow lines', tot.n, 'during a charts read', tot.v);
