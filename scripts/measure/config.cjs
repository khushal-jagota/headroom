// Shared settings for the measurement scripts. One place decides what they measure and where files go.
//   PANELS_URL    server to measure. Default: live. A scratch server is any other URL, e.g. http://127.0.0.1:8801
//   MEASURE_DIR   folder for inputs and results (urls.json, wsframes.json, readings.json, chiefpage.json, slow.log, *.json)
//                 Default: $TMPDIR/panels-measure
//   PANELS_ALLOW_WRITES=1   let the browser harness send non-GET requests. Refused unless the server is on 127.0.0.1.
const fs = require('fs'), os = require('os'), path = require('path');
const LIVE_URL = 'https://panels-vps.tail687c57.ts.net';
const u = new URL(process.env.PANELS_URL || LIVE_URL);
const BASE = u.origin;
const secure = u.protocol === 'https:';
const mod = require(secure ? 'https' : 'http');
const HOST = u.hostname.replace(/^\[|\]$/g, '');
const PORT = u.port ? +u.port : secure ? 443 : 80;
const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
const DIR = process.env.MEASURE_DIR || path.join(process.env.TMPDIR || os.tmpdir(), 'panels-measure');
fs.mkdirSync(DIR, { recursive: true });
const file = (name) => path.join(DIR, name);
const agent = (maxSockets) => new mod.Agent({ keepAlive: true, maxSockets });
// Plain GET request options for http(s).get, aimed at the target server.
const req = (p, extra = {}) => ({ host: HOST, port: PORT, path: p, ...extra });
const load = () => { try { return require('child_process').execSync('uptime').toString().match(/load averages?: ([\d.]+)/)[1]; } catch { return '?'; } };
const allowWrites = process.env.PANELS_ALLOW_WRITES === '1';
if (allowWrites && !isLocal) { console.error('PANELS_ALLOW_WRITES=1 is only allowed against a server on 127.0.0.1. Refusing: ' + BASE); process.exit(2); }
const wsUrl = BASE.replace(/^http/, 'ws');
module.exports = { LIVE_URL, BASE, HOST, PORT, mod, isLocal, DIR, file, agent, req, load, allowWrites, wsUrl };
