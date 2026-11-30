// Idle page: open one screen, do nothing for N seconds, count what the page reads again. Read-only.
const { open, BASE } = require('./lib.cjs'); const fs = require('fs');
const [hash, secs, out] = [process.argv[2], +process.argv[3], process.argv[4]];
(async () => {
  const { ctx, page, log } = await open({ profile: require('./config.cjs').file('profile') });
  const t0 = Date.now();
  await page.goto(BASE + '/' + hash, { waitUntil: 'load' });
  await page.waitForTimeout(secs * 1000);
  const by = {};
  for (const r of log.reqs) { if (!r.u.startsWith('/api')) continue; const k = r.u.split('?')[0].replace(/conv_[a-f0-9]+/, 'conv_X').replace(/(t|si)_[a-z0-9]{6,}/g, '$1_X') + (r.u.includes('resource-body') ? '?' + decodeURIComponent(r.u.split('key=')[1] || '').replace(/(t|si)_[a-z0-9]{6,}/g, '$1_X') : ''); const b = (by[k] = by[k] || { n: 0, ms: 0, bytes: 0, max: 0, failed: 0 }); b.n++; b.ms += r.dur; b.bytes += r.bytes || 0; b.max = Math.max(b.max, Math.round(r.dur)); if (r.failed) b.failed++; }
  const rows = Object.entries(by).sort((a, b) => b[1].ms - a[1].ms);
  for (const [k, b] of rows) console.log(String(b.n).padStart(4), 'x', String(Math.round(b.ms / b.n)).padStart(5), 'ms avg', String(b.max).padStart(5), 'max', String(Math.round(b.bytes / 1024)).padStart(7), 'KB total', b.failed ? 'failed ' + b.failed : '', k);
  const changes = log.ws.filter(f => f.dir === 'in' && f.k === '-:change').length;
  const wsIn = log.ws.filter(f => f.dir === 'in').reduce((s, f) => s + f.len, 0);
  console.log('change frames', changes, 'ws bytes in', wsIn, 'blocked', log.blocked.length, [...new Set(log.blocked.map(b => b.m + ' ' + b.u.replace(BASE, '').split('?')[0]))]);
  const readings = log.reqs.filter(r => r.u.includes('/readings')).map(r => [Math.round((r.start - t0) / 100) / 10, Math.round(r.dur), r.failed || 'ok']);
  console.log('readings (start s, ms):', JSON.stringify(readings));
  fs.writeFileSync(out, JSON.stringify({ hash, secs, by, changes, wsIn, readings, blocked: log.blocked.length }));
  await ctx.close();
})().catch(e => { console.error(e); process.exit(1); });
