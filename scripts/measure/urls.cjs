// Collect the distinct API reads that the screens make for a Ticket, a Manager, the Chief and review. Read-only.
const { open, BASE } = require('./lib.cjs'); const fs = require('fs');
(async () => {
  const { ctx, page, log } = await open({ profile: require('./config.cjs').file('profile') });
  await page.goto(BASE + '/#/review', { waitUntil: 'load' }); await page.waitForTimeout(4000);
  const click = async (sel) => { const el = page.locator(sel).first(); if (await el.count()) { await el.click(); await page.waitForTimeout(3500); } };
  const tickets = await page.$$eval('[data-ticket-id]', (els) => els.map((e) => e.getAttribute('data-ticket-id')));
  const marks = [];
  for (const [name, sel] of [['ticket', `[data-ticket-id="${tickets[2]}"]`], ['ticket2', `[data-ticket-id="${tickets[0]}"]`], ['manager', '[data-manager] >> nth=1'], ['manager-plain', '[data-manager] >> nth=0'], ['review', 'a[href="#/review"] >> nth=0']]) { const i = log.reqs.length; await click(sel); marks.push([name, [...new Set(log.reqs.slice(i).filter(r => r.u.startsWith('/api') && r.m === 'GET' && !r.failed).map(r => r.u))]]); }
  const wsOut = log.ws.filter(f => f.dir === 'out' && /subscribe/.test(f.head)).length;
  fs.writeFileSync(require('./config.cjs').file('urls.json'), JSON.stringify(marks)); console.log(marks.map(([n, u]) => n + ':' + u.length).join(' '), 'blocked', log.blocked.length);
  await ctx.close();
})().catch(e => { console.error(e); process.exit(1); });
