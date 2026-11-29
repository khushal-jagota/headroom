/**
 * Risk: a mail goes out twice, to an address the owner does not own, or as the wrong caller,
 * or a sign-in stores no usable login. Nothing else covers these routes. This reuses the real
 * core and record fixture of the credential request tests, with Google faked at fetch.
 */
import { afterEach, expect, test, vi } from 'vitest';
import { issue_launch_token } from '../agent_identity/data.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import {
  ConversationRoleMaterials,
  ConversationStartRequest,
  PromptDeliveryStarted,
} from '../conversation/contracts.ts';
import { create_credential_in_transaction } from '../credentials/actions.ts';
import { OWNER } from '../core/contracts.ts';
import { createGoogleAccountRoutes } from '../google_accounts/routes.ts';
import { pending_mail_approval_conversations } from '../google_accounts/pending.ts';
import { setup } from './conversation_core_fixture.ts';
import { create } from './ticket_fixture.ts';

const ORIGIN = 'http://127.0.0.1:9';
const LOGIN = 'owner@example.com';
const OWNER_HEADERS = { 'tailscale-user-login': LOGIN };

function fake_google() {
  const sent: string[] = [];
  const fetch = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init.body));
      return json({
        access_token: form.get('grant_type') === 'authorization_code' ? 'access-1' : 'access-2',
        expires_in: 3600,
        refresh_token: 'refresh-1',
        scope:
          'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
      });
    }
    const path = url.pathname.replace('/gmail/v1/users/me', '');
    if (path === '/profile') return json({ emailAddress: 'Wren@Example.com' });
    if (path === '/messages') return json({ messages: [{ id: 'm1' }] });
    if (path === '/messages/m1')
      return json({
        id: 'm1',
        threadId: 't1',
        snippet: 'Hello there',
        payload: {
          headers: [{ name: 'Subject', value: 'Greeting' }],
          mimeType: 'text/plain',
          body: { data: Buffer.from('Hello there').toString('base64url') },
        },
      });
    if (path === '/messages/send') {
      sent.push(JSON.parse(String(init.body)).raw);
      return json({ id: `sent-${sent.length}` });
    }
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  return { sent };
}
afterEach(() => vi.unstubAllGlobals());

test('the owner connects an account, an agent reads, and an approved mail goes out once', async () => {
  const google = fake_google();
  const f = setup();
  const ticket = create(f.database);
  const conversation_id = 'google-mail-proof';
  await f.core.start_conversation(
    new ConversationStartRequest({
      conversation_id,
      model: 'model',
      workspace_folder: '/workspace',
      role_materials: new ConversationRoleMaterials({
        role_text: 'Synthetic Gmail proof.',
        identity_environment_variables: [
          ['PLAN_ACTOR', 'worker'],
          ['PLAN_TICKET_ID', ticket.id],
        ],
      }),
    }),
  );
  const key_path = f.database_path + '.credential-key';
  f.database.write((tx) => {
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [conversation_id, ticket.id]);
    tx.run('INSERT INTO ticket_conversations(conversation_id,ticket_id) VALUES (?,?)', [
      conversation_id,
      ticket.id,
    ]);
    create_credential_in_transaction(
      tx,
      {
        reference: { scheme: 'local', name: 'google_oauth_client' },
        auth_kind: 'fields',
        secret: { kind: 'fields', fields: { client_id: 'client', client_secret: 'secret' } },
      },
      { principal: OWNER, now: 1, key_path },
    );
  });
  const sent_prompts = vi.spyOn(f.core, 'send').mockResolvedValue(new PromptDeliveryStarted());
  const app = await createApp(
    loadConfig(undefined, {
      PLAN_TEST_MODE: '1',
      PLAN_DB_PATH: f.database_path,
      PLAN_CREDENTIAL_KEY_PATH: key_path,
      PLAN_TRUSTED_INGRESS_PROVIDER: 'tailscale',
      PLAN_TRUSTED_INGRESS_ALLOWED_LOGIN: LOGIN,
      PLAN_TRUSTED_INGRESS_CANONICAL_ORIGIN: ORIGIN,
    }),
    {
      database: f.database,
      areas: [
        {
          prefix: '/api',
          routes: createGoogleAccountRoutes({
            core: f.core,
            writes: new ConversationHttpWriteScope(),
          }),
        },
      ],
    },
  );
  const agent = { Authorization: `Bearer ${issue_launch_token(f.database, conversation_id)}` };
  try {
    // Sign-in: the consent link returns to the home, which keeps the login.
    const start = await app.inject({
      method: 'POST',
      url: '/api/google-accounts/sign-in',
      headers: OWNER_HEADERS,
    });
    const consent = new URL(start.json().url);
    expect(consent.searchParams.get('redirect_uri')).toBe(
      ORIGIN + '/api/google-accounts/sign-in/return',
    );
    const back = await app.inject({
      method: 'GET',
      url: `/api/google-accounts/sign-in/return?code=c&state=${consent.searchParams.get('state')}`,
      headers: OWNER_HEADERS,
    });
    expect(back.statusCode).toBe(303);
    const accounts = await app.inject({
      method: 'GET',
      url: '/api/google-accounts',
      headers: agent,
    });
    expect(accounts.json().accounts).toEqual([
      expect.objectContaining({ email: 'wren@example.com' }),
    ]);

    // A caller with no Panels identity reads nothing.
    const anonymous = await app.inject({
      method: 'GET',
      url: '/api/gmail/search?account=wren@example.com&query=x',
    });
    expect(anonymous.json().error.code).toBe('agent_forbidden');
    const search = await app.inject({
      method: 'GET',
      url: '/api/gmail/search?account=wren@example.com&query=from:x',
      headers: agent,
    });
    expect(search.json().messages).toEqual([
      expect.objectContaining({ message_id: 'm1', subject: 'Greeting' }),
    ]);

    // The recipient rule holds for a direct send.
    const mail = { account: 'wren@example.com', subject: 'Test', body: 'Hello' };
    const outside = await app.inject({
      method: 'POST',
      url: '/api/gmail/send',
      headers: agent,
      payload: { ...mail, to: ['stranger@example.org'] },
    });
    expect(outside.json().error.code).toBe('recipient_not_allowed');
    expect(google.sent).toHaveLength(0);

    // A proposed mail waits on the owner, and two approvals send it once.
    const proposed = await app.inject({
      method: 'POST',
      url: '/api/gmail/mail-approvals',
      headers: agent,
      payload: { ...mail, to: ['wren@example.com'], reason: 'Proof' },
    });
    expect(proposed.json()).toMatchObject({ state: 'pending' });
    const approval_id = proposed.json().approval_id;
    expect(
      f.database.read((sql) =>
        pending_mail_approval_conversations(sql, new Set([conversation_id])),
      ),
    ).toEqual(new Set([conversation_id]));
    const approve = () =>
      app.inject({
        method: 'POST',
        url: `/api/mail-approvals/${approval_id}/approve`,
        headers: OWNER_HEADERS,
      });
    const [first, second] = await Promise.all([approve(), approve()]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    expect(google.sent).toHaveLength(1);
    expect((first.statusCode === 200 ? first : second).json()).toMatchObject({
      state: 'sent',
      detail: 'sent-1',
    });
    expect(
      f.database.read((sql) =>
        pending_mail_approval_conversations(sql, new Set([conversation_id])),
      ),
    ).toEqual(new Set());
    expect(sent_prompts).toHaveBeenCalledTimes(1);
    expect(sent_prompts.mock.calls[0]![0]).toBe(conversation_id);
    // No login reaches the conversation record.
    const record = f.database.read((sql) =>
      sql.all<{ payload: string }>('SELECT payload FROM conversation_events'),
    );
    expect(JSON.stringify(record)).not.toMatch(/refresh-1|access-1|access-2/);
  } finally {
    await app.close();
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});
