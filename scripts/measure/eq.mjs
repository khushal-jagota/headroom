import fs from 'node:fs';
import { createRequire } from 'node:module'; const C = createRequire(import.meta.url)('./config.cjs');
// Chart code comes from the checkout this folder sits in. PANELS_CHECKOUT points at another checkout (for a before/after run).
const ROOT = (process.env.PANELS_CHECKOUT || new URL('../../', import.meta.url).pathname).replace(/\/$/, '');
// compare replay output with live, ignoring "today" drift: re-run bench logic inline
const W = process.argv[2] ? process.argv[2].replace(/\/$/, '') : ROOT;
const { dataset_chart_projection } = await import(W + '/server/goals/logic/categories.ts');
const live = JSON.parse(fs.readFileSync(C.file('readings.json'), 'utf8')); const page = JSON.parse(fs.readFileSync(C.file('chiefpage.json'), 'utf8'));
const blocks = []; (function w(v) { if (Array.isArray(v)) v.forEach(w); else if (v && typeof v === 'object') { if (v.type === 'chart') blocks.push(v); Object.values(v).forEach(w); } })(page);
const readings = new Map();
for (const b of blocks) { const id = b.binding.dataset_id; const out = live.charts[b.id]; const prev = readings.get(id); if (!prev || prev.results.length < out.dataset_results.length) { const r = out.dataset_results; const labels = []; for (const s of out.ranges.at(-1).series) { const m = /^category:"(.*)"$/.exec(s.key); if (m) labels.push({ dataset_id: id, dimension: b.binding.group_by, code: m[1], label: s.label }); } readings.set(id, { datasets: [{ id, name: id, timezone: out.timezone }], results: r, labels, missing: [], truncated: false, first_date: '0001-01-01', last_date: '9999-12-31', sources: [] }); } }
const now = Math.floor(Date.now() / 1000); let same = 0, diff = [];
for (const b of blocks) { const reading = readings.get(b.binding.dataset_id); const o = dataset_chart_projection(b, reading, { now, earliest_date: reading.results[0].date }); if (JSON.stringify(o) === JSON.stringify(live.charts[b.id])) same++; else diff.push(b.id); }
console.log('identical charts', same, 'of', blocks.length, diff.slice(0, 5), 'timezone', [...new Set(Object.values(live.charts).map(c => c.timezone))]);
