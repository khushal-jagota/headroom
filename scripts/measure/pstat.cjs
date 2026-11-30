const j = JSON.parse(require('fs').readFileSync(process.argv[2])); const l = j.rows.map(r => r[1]).filter(x => x >= 0);
const s = [...l].sort((a, b) => a - b); const q = p => Math.round(s[Math.floor(p * (s.length - 1))]);
console.log(process.argv[2], 'load', j.start.load, '->', j.end.load, 'n', l.length, 'p50', q(.5), 'p90', q(.9), 'p99', q(.99), 'max', Math.round(s.at(-1)), '| >150ms', l.filter(x => x > 150).length, '>500ms', l.filter(x => x > 500).length, '>1s', l.filter(x => x > 1000).length, 'err', j.rows.length - l.length);
console.log(' slow (sec-from-start:ms):', j.rows.filter(r => r[1] > 150).map(r => ((r[0] - j.start.at) / 1000).toFixed(1) + ':' + Math.round(r[1])).join(' '));
