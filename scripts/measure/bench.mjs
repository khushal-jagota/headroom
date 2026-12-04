// Local replay of the chart computation, with the live answer as input. No server, no database.
import fs from 'node:fs';
import { createRequire } from 'node:module'; const C = createRequire(import.meta.url)('./config.cjs');
// Chart code comes from the checkout this folder sits in. PANELS_CHECKOUT points at another checkout (for a before/after run).
const ROOT = (process.env.PANELS_CHECKOUT || new URL('../../', import.meta.url).pathname).replace(/\/$/, '');
const { dataset_chart_projection } = await import(ROOT + '/server/pages/logic/categories.ts');
const dates = await import(ROOT + '/server/measures/logic/dates.ts');
const live = JSON.parse(fs.readFileSync(C.file('readings.json'), 'utf8'));
const page = JSON.parse(fs.readFileSync(C.file('chiefpage.json'), 'utf8'));
const blocks = []; (function w(v) { if (Array.isArray(v)) v.forEach(w); else if (v && typeof v === 'object') { if (v.type === 'chart') blocks.push(v); Object.values(v).forEach(w); } })(page);
// one reading per dataset, rebuilt from the results that the live answer carries
const readings = new Map();
for (const b of blocks) { const id = b.binding.dataset_id; const out = live.charts[b.id]; if (!out?.dataset_results?.length) continue; const prev = readings.get(id); if (!prev || prev.results.length < out.dataset_results.length) { const r = out.dataset_results; const labels = []; for (const s of out.ranges.at(-1).series) { const m = /^category:"(.*)"$/.exec(s.key); if (m) labels.push({ dataset_id: id, dimension: b.binding.group_by, code: m[1], label: s.label }); }
  readings.set(id, { datasets: [{ id, name: id, timezone: out.timezone, dimensions: r[0].output?.dimensions, fields: r[0].output?.fields }], results: r, labels, missing: [], truncated: false, first_date: '0001-01-01', last_date: '9999-12-31', sources: [] }); } }
const now = Math.floor(Date.now() / 1000);
function run() { const out = {}; for (const b of blocks) { const reading = readings.get(b.binding.dataset_id); if (!reading) continue; const earliest = reading.results[0].date; out[b.id] = dataset_chart_projection(b, reading, { now, earliest_date: earliest }); } return out; }
let calls = 0, intl = 0; const RealDTF = Intl.DateTimeFormat;
if (process.env.COUNT) { Intl.DateTimeFormat = function (...a) { intl++; return new RealDTF(...a); }; Intl.DateTimeFormat.prototype = RealDTF.prototype; }
const t = []; let out;
for (let i = 0; i < (+process.env.N || 3); i++) { const s = performance.now(); out = run(); t.push(Math.round(performance.now() - s)); }
const s1 = performance.now(); const text = JSON.stringify(out); const s2 = performance.now(); const zlib = await import('node:zlib'); const gz = zlib.gzipSync(text, { level: 4 }); const s3 = performance.now();
console.log(JSON.stringify({ charts: Object.keys(out).length, of: blocks.length, compute_ms: t, intl_constructions_per_run: process.env.COUNT ? Math.round(intl / t.length) : undefined, json_bytes: text.length, stringify_ms: Math.round(s2 - s1), gzip_ms: Math.round(s3 - s2), gzip_bytes: gz.length, live_bytes: JSON.stringify(live.charts).length }));
