#!/usr/bin/env node
// Spike helper. `node connect.mjs link <label>` prints a 30-minute Nango Connect link for
// Gmail, asking Google only for read and compose (drafts and send).
// `node connect.mjs status` prints each Gmail connection with its granted scopes.
// `node connect.mjs delete` deletes every Gmail connection in the environment.
// Never prints a token or the secret key.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const NANGO = process.env.NANGO_HOST ?? 'https://api.nango.dev';
const KEY = readFileSync(process.env.NANGO_GMAIL_KEY_FILE ?? join(homedir(), '.config', 'nango-gmail-spike', 'secret-key'), 'utf8').trim();
const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose'];

async function nango(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${NANGO}${path}`, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path.split('?')[0]}: ${response.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

async function gmail_integration() {
  const { data } = await nango('/integrations');
  const found = (data ?? []).filter((i) => i.provider === 'google-mail');
  if (found.length !== 1) throw new Error(`Expected one Gmail integration, found ${found.length}.`);
  return found[0].unique_key;
}

const [command, label, mode] = process.argv.slice(2);
// `link <label> full` asks for the managed app's own scopes. Google blocks the narrow request
// ("This app is blocked"), because Nango's app is verified only for its own scope set.
if (command === 'link') {
  const integration = await gmail_integration();
  const { data } = await nango('/connect/sessions', {
    method: 'POST',
    body: {
      tags: { end_user_id: 'owner', label: label ?? 'gmail' },
      allowed_integrations: [integration],
      ...(mode === 'full' ? {} : { integrations_config_defaults: { [integration]: { connection_config: { oauth_scopes_override: SCOPES.join(',') } } } }),
    },
  });
  console.log(JSON.stringify({ connect_link: data.connect_link, expires_at: data.expires_at }));
} else if (command === 'status' || command === 'delete') {
  const { connections } = await nango('/connections');
  for (const c of connections.filter((x) => x.provider === 'google-mail')) {
    if (command === 'delete') {
      await nango(`/connections/${encodeURIComponent(c.connection_id)}?provider_config_key=${encodeURIComponent(c.provider_config_key)}`, { method: 'DELETE' });
      console.log(JSON.stringify({ deleted: c.connection_id }));
      continue;
    }
    const full = await nango(`/connections/${encodeURIComponent(c.connection_id)}?provider_config_key=${encodeURIComponent(c.provider_config_key)}`);
    const scope = full.credentials?.raw?.scope ?? full.connection_config?.oauth_scopes_override ?? 'unknown';
    console.log(JSON.stringify({ connection_id: c.connection_id, tags: c.tags, created: c.created, errors: c.errors, scope }));
  }
} else {
  console.error('usage: connect.mjs link <label> | status | delete');
  process.exit(2);
}
