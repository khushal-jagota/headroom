// Sum main-thread time by event kind in a trace, between the click and the end.
const fs = require('fs'); const ev = JSON.parse(fs.readFileSync(process.argv[2]));
const main = ev.find(e => e.name === 'thread_name' && e.args?.name === 'CrBrowserMain') ; const rm = ev.filter(e => e.name === 'thread_name' && e.args?.name === 'CrRendererMain');
const tids = new Set(rm.map(e => e.pid + ':' + e.tid));
const click = ev.find(e => e.name === 'EventDispatch' && e.args?.data?.type === 'pointerdown' && tids.has(e.pid + ':' + e.tid));
const t0 = click ? click.ts : Math.min(...ev.filter(e => e.ts).map(e => e.ts)); const names = ['RunTask', 'FunctionCall', 'EvaluateScript', 'v8.run', 'TimerFire', 'FireAnimationFrame', 'EventDispatch', 'UpdateLayoutTree', 'Layout', 'PrePaint', 'Paint', 'Layerize', 'Commit', 'ParseHTML', 'MajorGC', 'MinorGC', 'V8.GC_SCAVENGER', 'RunMicrotasks', 'XHRReadyStateChange', 'WebSocketReceive', 'HitTest'];
const win = +process.argv[3] || 1500; const sum = {}; let tasks = [];
for (const e of ev) { if (e.ph !== 'X' || !tids.has(e.pid + ':' + e.tid) || e.ts < t0 || e.ts > t0 + win * 1000) continue; if (names.includes(e.name)) sum[e.name] = (sum[e.name] || 0) + e.dur / 1000; if (e.name === 'RunTask' && e.dur > 30000) tasks.push([Math.round((e.ts - t0) / 1000), Math.round(e.dur / 1000)]); }
console.log(process.argv[2], 'click found', !!click, 'window ms', win); console.log(Object.entries(sum).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + '=' + Math.round(v)).join('  ')); console.log('tasks >30ms [at,dur]:', JSON.stringify(tasks));
