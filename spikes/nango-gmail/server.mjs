#!/usr/bin/env node
// Spike: a small MCP tool server that reaches Gmail through Nango's proxy.
// Nango keeps and refreshes the Google logins. This server holds only the Nango
// secret key, read from a private file on this machine. No dependencies: MCP over
// stdio is newline-delimited JSON-RPC 2.0.
//
// Key file: $NANGO_GMAIL_KEY_FILE, or ~/.config/nango-gmail-spike/secret-key (mode 600).
// Optional: ~/.config/nango-gmail-spike/extra-recipients (one address per line).
// Sends go only to the connected accounts' own addresses, plus that optional list.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const NANGO = process.env.NANGO_HOST ?? 'https://api.nango.dev';
const CONFIG_DIR = join(homedir(), '.config', 'nango-gmail-spike');
const KEY_FILE = process.env.NANGO_GMAIL_KEY_FILE ?? join(CONFIG_DIR, 'secret-key');

function secret_key() {
  try {
    const key = readFileSync(KEY_FILE, 'utf8').trim();
    if (key) return key;
  } catch {}
  throw new Error(`No Nango secret key in ${KEY_FILE}. The owner saves it there once on each machine.`);
}

function extra_recipients() {
  try {
    return readFileSync(join(CONFIG_DIR, 'extra-recipients'), 'utf8')
      .split('\n').map((line) => line.trim().toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

async function nango(path, { method = 'GET', headers = {}, body } = {}) {
  const response = await fetch(`${NANGO}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secret_key()}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Nango ${method} ${path.split('?')[0]} failed: ${response.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

// --- Accounts: every Gmail connection in the Nango environment, named by its address.

let accounts_cache = null;

async function accounts() {
  if (accounts_cache) return accounts_cache;
  const listed = await nango('/connections');
  const gmail = (listed.connections ?? []).filter((c) => c.provider === 'google-mail');
  const found = [];
  for (const c of gmail) {
    const ref = { connection_id: c.connection_id, integration: c.provider_config_key };
    const profile = await gmail_call(ref, '/gmail/v1/users/me/profile');
    found.push({ ...ref, email: profile.emailAddress.toLowerCase() });
  }
  accounts_cache = found;
  return found;
}

async function account(email) {
  const all = await accounts();
  const match = all.find((a) => a.email === String(email ?? '').toLowerCase());
  if (!match) throw new Error(`No connected Gmail account "${email}". Connected: ${all.map((a) => a.email).join(', ') || 'none'}.`);
  return match;
}

function gmail_call(ref, path, options = {}) {
  return nango(`/proxy${path}`, {
    ...options,
    headers: { 'Provider-Config-Key': ref.integration, 'Connection-Id': ref.connection_id },
  });
}

// --- Mail helpers.

function header(message, name) {
  const h = (message.payload?.headers ?? []).find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h ? h.value : '';
}

function decode(data) {
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

function body_text(part) {
  if (!part) return '';
  if (part.mimeType === 'text/plain' && part.body?.data) return decode(part.body.data);
  for (const child of part.parts ?? []) {
    const text = body_text(child);
    if (text) return text;
  }
  if (part.mimeType === 'text/html' && part.body?.data)
    return decode(part.body.data).replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return '';
}

function addresses(field) {
  return String(field ?? '').split(',').map((a) => a.trim()).filter(Boolean)
    .map((a) => (a.match(/<([^>]+)>/)?.[1] ?? a).toLowerCase());
}

async function check_recipients(to, cc) {
  const allowed = new Set([...(await accounts()).map((a) => a.email), ...extra_recipients()]);
  const refused = [...addresses(to), ...addresses(cc)].filter((a) => !allowed.has(a));
  if (addresses(to).length === 0) throw new Error('A mail needs at least one "to" address.');
  if (refused.length)
    throw new Error(`Refused: ${refused.join(', ')} is not on the spike's list of the owner's own addresses. During the spike, mail goes only to the owner.`);
}

function raw_mail({ from, to, cc, subject, body }) {
  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(body, 'utf8').toString('base64'),
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

function link(email, id) {
  return `https://mail.google.com/mail/u/${encodeURIComponent(email)}/#all/${id}`;
}

// --- Tools.

const ACCOUNT = { type: 'string', description: 'The Gmail address of a connected account. See list_accounts.' };
const MAIL = {
  account: ACCOUNT,
  to: { type: 'string', description: 'Comma-separated recipient addresses.' },
  cc: { type: 'string', description: 'Optional comma-separated Cc addresses.' },
  subject: { type: 'string' },
  body: { type: 'string', description: 'Plain text body.' },
};

const tools = {
  list_accounts: {
    description: 'List the Gmail accounts that the owner connected through Nango.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async run() {
      return (await accounts()).map((a) => a.email);
    },
  },
  search_mail: {
    description: 'Search one Gmail account with Gmail search syntax, for example "is:unread newer_than:2d". Returns sender, subject, date and snippet. Does not mark anything read.',
    inputSchema: {
      type: 'object',
      properties: { account: ACCOUNT, query: { type: 'string' }, max_results: { type: 'number', description: 'Default 10, at most 25.' } },
      required: ['account'],
    },
    annotations: { readOnlyHint: true },
    async run({ account: email, query = '', max_results = 10 }) {
      const ref = await account(email);
      const n = Math.min(Math.max(1, Number(max_results) || 10), 25);
      const list = await gmail_call(ref, `/gmail/v1/users/me/messages?maxResults=${n}&q=${encodeURIComponent(query)}`);
      const out = [];
      for (const { id } of list.messages ?? []) {
        const m = await gmail_call(ref, `/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`);
        out.push({ id, thread_id: m.threadId, from: header(m, 'From'), to: header(m, 'To'), subject: header(m, 'Subject'), date: header(m, 'Date'), snippet: m.snippet, unread: (m.labelIds ?? []).includes('UNREAD') });
      }
      return out;
    },
  },
  read_mail: {
    description: 'Read one message in full, as plain text. Does not mark it read.',
    inputSchema: { type: 'object', properties: { account: ACCOUNT, message_id: { type: 'string' } }, required: ['account', 'message_id'] },
    annotations: { readOnlyHint: true },
    async run({ account: email, message_id }) {
      const ref = await account(email);
      const m = await gmail_call(ref, `/gmail/v1/users/me/messages/${encodeURIComponent(message_id)}?format=full`);
      return { id: m.id, thread_id: m.threadId, from: header(m, 'From'), to: header(m, 'To'), cc: header(m, 'Cc'), subject: header(m, 'Subject'), date: header(m, 'Date'), labels: m.labelIds, body: body_text(m.payload).slice(0, 20000) };
    },
  },
  send_mail: {
    description: 'Send a mail now, from one connected account. Use this only when the owner told you to send directly. Otherwise use draft_for_approval.',
    inputSchema: { type: 'object', properties: MAIL, required: ['account', 'to', 'subject', 'body'] },
    annotations: { destructiveHint: true, openWorldHint: true },
    async run({ account: email, to, cc, subject, body }) {
      const ref = await account(email);
      await check_recipients(to, cc);
      const sent = await gmail_call(ref, '/gmail/v1/users/me/messages/send', { method: 'POST', body: { raw: raw_mail({ from: ref.email, to, cc, subject, body }) } });
      return { sent: true, message_id: sent.id, thread_id: sent.threadId, link: link(ref.email, sent.id) };
    },
  },
  draft_for_approval: {
    description: 'Prepare a mail for the owner to approve. This saves a Gmail draft and sends nothing. Then show the owner the exact recipient, subject and body in a Panels message, and ask for approval. Call send_draft only after the owner approves that draft in chat. If the owner asks for changes, make a new draft.',
    inputSchema: { type: 'object', properties: MAIL, required: ['account', 'to', 'subject', 'body'] },
    async run({ account: email, to, cc, subject, body }) {
      const ref = await account(email);
      await check_recipients(to, cc);
      const draft = await gmail_call(ref, '/gmail/v1/users/me/drafts', { method: 'POST', body: { message: { raw: raw_mail({ from: ref.email, to, cc, subject, body }) } } });
      return { draft_id: draft.id, from: ref.email, to, cc: cc ?? '', subject, body, next: 'Send the owner this mail for approval with panels send-message. Wait for an explicit approval. Then call send_draft with this draft_id.' };
    },
  },
  send_draft: {
    description: 'Send a draft that the owner approved in chat. Never call this without that approval.',
    inputSchema: { type: 'object', properties: { account: ACCOUNT, draft_id: { type: 'string' } }, required: ['account', 'draft_id'] },
    annotations: { destructiveHint: true, openWorldHint: true },
    async run({ account: email, draft_id }) {
      const ref = await account(email);
      const draft = await gmail_call(ref, `/gmail/v1/users/me/drafts/${encodeURIComponent(draft_id)}?format=metadata`);
      await check_recipients(header(draft.message, 'To'), header(draft.message, 'Cc'));
      const sent = await gmail_call(ref, '/gmail/v1/users/me/drafts/send', { method: 'POST', body: { id: draft_id } });
      return { sent: true, message_id: sent.id, thread_id: sent.threadId, link: link(ref.email, sent.id) };
    },
  },
};

// --- MCP over stdio.

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}
function fail(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications need no answer
  if (method === 'initialize')
    return reply(id, {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'nango-gmail', version: '0.1.0' },
      instructions: 'Gmail for the owner\'s connected accounts, through Nango. Reads are free. Send directly only when told to; otherwise draft_for_approval, ask the owner, then send_draft. Mail goes only to the owner\'s own addresses during the spike.',
    });
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list')
    return reply(id, { tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema, ...(t.annotations ? { annotations: t.annotations } : {}) })) });
  if (method === 'tools/call') {
    const tool = tools[params?.name];
    if (!tool) return fail(id, -32602, `Unknown tool ${params?.name}`);
    try {
      const result = await tool.run(params.arguments ?? {});
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
    } catch (error) {
      return reply(id, { isError: true, content: [{ type: 'text', text: String(error?.message ?? error) }] });
    }
  }
  return fail(id, -32601, `Method not found: ${method}`);
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return fail(null, -32700, 'Parse error');
  }
  handle(msg).catch((error) => fail(msg.id ?? null, -32603, String(error?.message ?? error)));
});
