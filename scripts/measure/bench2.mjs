// Counterfactual: same replay, but the time zone formatter and the zone file check are reused.
import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const Real = Intl.DateTimeFormat; const cache = new Map();
Intl.DateTimeFormat = function (l, o) { const k = l + JSON.stringify(o); let v = cache.get(k); if (!v) cache.set(k, (v = new Real(l, o))); return v; }; Intl.DateTimeFormat.prototype = Real.prototype;
const realExists = fs.existsSync; const seen = new Map(); fs.existsSync = (p) => { let v = seen.get(p); if (v === undefined) seen.set(p, (v = realExists(p))); return v; }; syncBuiltinESMExports();
await import('./bench.mjs');
