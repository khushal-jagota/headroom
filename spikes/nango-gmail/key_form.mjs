#!/usr/bin/env node
// Spike helper: a one-field page where the owner enters the Nango secret key.
// It writes the key to ~/.config/nango-gmail-spike/secret-key (mode 600) on this machine,
// checks it against Nango, and never shows or logs it.
// It also offers one single-use handoff, so that the Mac test Ticket can fetch the key
// once over the tailnet: GET <base>handoff/<token>. The token is printed to stdout.
// Usage: node key_form.mjs <port> <base_path>

import { createServer } from 'node:http';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

const [port, base] = [Number(process.argv[2]), process.argv[3] ?? '/'];
const DIR = join(homedir(), '.config', 'nango-gmail-spike');
const FILE = join(DIR, 'secret-key');
let handoff_token = null;

const page = (message = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nango key</title>
<style>:root{--bg:#fbfaf7;--fg:#1d1d1b;--muted:#5f5e58;--line:#d8d5cc;--accent:#2f5d8a}
@media (prefers-color-scheme:dark){:root{--bg:#18191b;--fg:#ecebe6;--muted:#a3a29b;--line:#3a3b40;--accent:#8db7e0}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,system-ui,sans-serif}
main{max-width:520px;margin:0 auto;padding:40px 16px}h1{font-size:22px;margin:0 0 8px}p{color:var(--muted)}
input{width:100%;box-sizing:border-box;font:inherit;padding:10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--fg)}
button{margin-top:12px;font:inherit;padding:8px 16px;border:0;border-radius:8px;background:var(--accent);color:var(--bg)}
.msg{color:var(--fg);font-weight:600}</style></head><body><main>
<h1>Nango secret key</h1>
<p>Paste the key from Nango › Environment Settings › API Keys. It is saved on the VPS only, in a private file, and is never shown again. The Mac test Ticket then fetches it once.</p>
${message ? `<p class="msg">${message}</p>` : ''}
<form method="post" action="${base}"><input type="password" name="key" autocomplete="off" required placeholder="Secret key"><button>Save</button></form>
<p>Saved now: ${existsSync(FILE) ? 'yes' : 'no'}.</p></main></body></html>`;

async function check(key) {
  const r = await fetch('https://api.nango.dev/connections', { headers: { Authorization: `Bearer ${key}` } });
  return r.ok ? null : `Nango refused the key (${r.status}). Check that you copied the secret key of the environment that holds Gmail.`;
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (status, body, type = 'text/html; charset=utf-8') => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  if (req.method === 'GET' && url.pathname === base) return send(200, page());
  if (req.method === 'POST' && url.pathname === base) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const key = (new URLSearchParams(raw).get('key') ?? '').trim().replace(/^Bearer\s+/i, '');
    if (!key) return send(400, page('No key entered.'));
    const problem = await check(key).catch(() => 'Nango could not be reached. Try again.');
    if (problem) return send(400, page(problem));
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    writeFileSync(FILE, key, { mode: 0o600 });
    handoff_token = randomBytes(24).toString('base64url');
    console.log(JSON.stringify({ saved: true, handoff_path: `${base}handoff/${handoff_token}` }));
    return send(200, page('Saved, and Nango accepts it. You can close this page.'));
  }
  const m = url.pathname.match(/handoff\/([A-Za-z0-9_-]+)$/);
  if (req.method === 'GET' && m && url.pathname.startsWith(base)) {
    if (!handoff_token || m[1] !== handoff_token) return send(404, 'gone', 'text/plain');
    handoff_token = null;
    console.log(JSON.stringify({ handoff_used: true }));
    return send(200, readFileSync(FILE, 'utf8'), 'text/plain');
  }
  send(404, 'not found', 'text/plain');
}).listen(port, '127.0.0.1', () => console.log(JSON.stringify({ listening: port, base })));
