const fs = require('fs'); const L = fs.readFileSync(process.argv[2] || require('./config.cjs').file('slow.log'), 'utf8').split('\n').filter(l => l.includes('slow_task')).map(l => { const t = l.slice(0, 25); try { return { t: new Date(t), hour: t.slice(0, 13), ...JSON.parse(l.slice(l.indexOf('slow_task') + 10)) }; } catch { return null; } }).filter(Boolean);
const ev = L.filter(x => x.kind === 'event_loop_minute'); const charts = L.filter(x => x.kind === 'http' && x.label === 'GET /api/chief/page/readings');
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(p * (s.length - 1))]; };
console.log('window', L[0].t.toISOString(), '->', L.at(-1).t.toISOString());
console.log('charts reads', charts.length, 'total s', Math.round(charts.reduce((s, x) => s + x.ms, 0) / 1000), 'median ms', q(charts.map(x => x.ms), .5), 'p10', q(charts.map(x => x.ms), .1), 'p90', q(charts.map(x => x.ms), .9), 'bytes', [...new Set(charts.map(x => x.bytes))].slice(0, 6));
console.log('event-loop minutes', ev.length, 'max_ms: >=1s', ev.filter(x => x.max_ms >= 1000).length, '>=2s', ev.filter(x => x.max_ms >= 2000).length, '>=250ms', ev.filter(x => x.max_ms >= 250).length, 'median of max', q(ev.map(x => x.max_ms), .5), 'median p99', q(ev.map(x => x.p99_ms), .5), 'median p50', q(ev.map(x => x.p50_ms), .5), 'worst', Math.max(...ev.map(x => x.max_ms)));
// per hour: chart reads, blocked seconds, minutes with max>=1s
const hours = {}; for (const c of charts) { const h = (hours[c.hour] = hours[c.hour] || { n: 0, s: 0, bad: 0, min: 0 }); h.n++; h.s += c.ms / 1000; } for (const e of ev) { const h = (hours[e.hour] = hours[e.hour] || { n: 0, s: 0, bad: 0, min: 0 }); h.min++; if (e.max_ms >= 1000) h.bad++; }
for (const [h, v] of Object.entries(hours).sort()) console.log(h.slice(5), 'reads', String(v.n).padStart(3), 'blocked s', String(Math.round(v.s)).padStart(4), 'minutes with a stall >=1s', v.bad, '/', v.min);
// minutes with stall>=1s that have NO chart read in that minute or the previous
const cm = new Set(charts.map(c => c.t.toISOString().slice(0, 16))); const prev = d => new Date(d.getTime() - 60000).toISOString().slice(0, 16);
const badMin = ev.filter(x => x.max_ms >= 1000); const unexplained = badMin.filter(e => !cm.has(e.t.toISOString().slice(0, 16)) && !cm.has(prev(e.t)));
console.log('minutes with stall >=1s:', badMin.length, 'of which no charts read in that minute:', unexplained.length, unexplained.slice(0, 12).map(e => e.t.toISOString().slice(5, 16) + ':' + e.max_ms).join(' '));
// other blockers >= 500ms (non long-poll)
const other = L.filter(x => /^db\./.test(x.kind) && x.ms >= 500 && !/managers\/routes.ts:456/.test(x.caller || x.label || '')); const by = {}; for (const o of other) { const k = o.kind + ' ' + String(o.caller || o.label).split('/server/')[1]; by[k] = by[k] || { n: 0, max: 0 }; by[k].n++; by[k].max = Math.max(by[k].max, o.ms); } console.log(by);
console.log(JSON.stringify(L.find(x => x.kind === 'db.read')));
