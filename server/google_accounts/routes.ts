/**
 * Google accounts: the owner's sign-in, and the Gmail calls that agents make through the home.
 * Every agent call arrives here as that agent, over its machine's existing channel.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { requireOwner } from '../core/authority/identity.ts';
import type { RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import type { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import {
  GoogleAccessTokens,
  connected_addresses,
  list_accounts,
  read_client,
  save_login,
} from './accounts.ts';
import * as google from './google.ts';
import { body_text, header, normalized_address, outgoing_mail, raw_message } from './logic/mail.ts';
import type { OutgoingMail } from './logic/mail.ts';
import { MailApprovalOperations } from './mail_approvals.ts';

/** A sign-in must come back within this time. */
const SIGN_IN_LIMIT_MS = 15 * 60_000;
const RETURN_PATH = '/api/google-accounts/sign-in/return';
const SETTINGS_ADDRESS = '/#/settings/connections';

export interface GoogleAccountRouteContext {
  readonly core: SqliteProcessConversationSystem;
  readonly writes: ConversationHttpWriteScope;
}

/** Owner and agents may use the accounts. A caller with no Panels identity may not. */
function require_known_caller(ctx: RequestContext): void {
  if (!['owner', 'chief', 'manager', 'ticket'].includes(ctx.principal.kind))
    throw new PlannerError(
      'agent_forbidden',
      'Google accounts need the owner or an agent with a Panels identity',
    );
}

function html_page(text: string): string {
  const safe = text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Google sign-in</title><body style="font:16px system-ui;margin:2rem"><p>${safe}</p><p><a href="${SETTINGS_ADDRESS}">Back to Connections</a></p></body>`;
}

export function createGoogleAccountRoutes(
  context: GoogleAccountRouteContext | null,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const key_path = services.config.credential_key_path;
    const tokens = new GoogleAccessTokens(services.database, key_path);
    const pending_sign_ins = new Map<string, { verifier: string; started_ms: number }>();

    const redirect_uri = (): string => {
      const origin = services.config.trusted_ingress_canonical_origin;
      if (!origin)
        throw new PlannerError(
          'validation',
          'Google sign-in needs the home HTTPS address (trusted ingress)',
        );
      return origin + RETURN_PATH;
    };
    const account_of = (sql: Parameters<typeof connected_addresses>[0], raw: unknown): string => {
      const email = normalized_address(raw);
      if (!connected_addresses(sql).includes(email))
        throw new PlannerError('not_found', `no Google account ${email} is connected`);
      return email;
    };
    const send_mail = async (mail: OutgoingMail): Promise<string> => {
      const token = await tokens.access_token(mail.account);
      const sent = await google.gmail(token, '/messages/send', {
        method: 'POST',
        json: { raw: raw_message(mail) },
      });
      return String(sent.id);
    };
    const approvals =
      context === null
        ? null
        : new MailApprovalOperations({
            database: services.database,
            core: context.core,
            writes: context.writes,
            send_mail,
          });
    const active_approvals = (): MailApprovalOperations => {
      if (approvals === null) throw new HttpError(503, 'the conversation system is unavailable');
      return approvals;
    };
    const known = (request: FastifyRequest): RequestContext => {
      const ctx = services.identity(request);
      require_known_caller(ctx);
      return ctx;
    };

    app.get('/google-accounts', async (request) => {
      known(request);
      return services.database.read((sql) => {
        let client_saved = true;
        try {
          read_client(sql, key_path);
        } catch {
          client_saved = false;
        }
        return {
          accounts: list_accounts(sql),
          client_saved,
          redirect_uri: services.config.trusted_ingress_canonical_origin
            ? services.config.trusted_ingress_canonical_origin + RETURN_PATH
            : null,
        };
      });
    });

    app.post('/google-accounts/sign-in', async (request) => {
      requireOwner(services.identity(request));
      const client = services.database.read((sql) => read_client(sql, key_path));
      const now = Date.now();
      for (const [state, entry] of pending_sign_ins)
        if (now - entry.started_ms > SIGN_IN_LIMIT_MS) pending_sign_ins.delete(state);
      const state = randomBytes(24).toString('base64url');
      const verifier = randomBytes(48).toString('base64url');
      pending_sign_ins.set(state, { verifier, started_ms: now });
      return {
        url: google.consent_url(client, {
          redirect_uri: redirect_uri(),
          state,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        }),
      };
    });

    app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
      '/google-accounts/sign-in/return',
      async (request, reply) => {
        requireOwner(services.identity(request));
        reply.type('text/html; charset=utf-8');
        const { code, state, error } = request.query;
        const pending = state === undefined ? undefined : pending_sign_ins.get(state);
        if (state !== undefined) pending_sign_ins.delete(state);
        if (error) return html_page(`Google did not connect the account: ${error}.`);
        if (!code || !pending || Date.now() - pending.started_ms > SIGN_IN_LIMIT_MS) {
          reply.code(400);
          return html_page('This sign-in is unknown or too old. Start it again from Connections.');
        }
        const client = services.database.read((sql) => read_client(sql, key_path));
        const granted = await google.exchange_code(client, {
          code,
          redirect_uri: redirect_uri(),
          code_verifier: pending.verifier,
        });
        if (granted.refresh_token === null) {
          reply.code(502);
          return html_page('Google returned no long-lived login. Start the sign-in again.');
        }
        const missing = google.GMAIL_SCOPES.filter((scope) => !granted.scope.includes(scope));
        if (missing.length) {
          await google.revoke(granted.refresh_token);
          reply.code(400);
          return html_page(
            'Google connected the account without permission to read and send mail. Tick both boxes on the consent screen.',
          );
        }
        const profile = await google.gmail(granted.access_token, '/profile');
        const email = normalized_address(profile.emailAddress);
        services.database.write((tx) =>
          save_login(
            tx,
            { email, refresh_token: granted.refresh_token!, scope: granted.scope },
            {
              principal: services.identity(request).principal,
              now: services.clock.nowUnix(),
              key_path,
            },
          ),
        );
        tokens.remember(email, granted);
        return reply.redirect(SETTINGS_ADDRESS, 303);
      },
    );

    app.delete<{ Params: { email: string } }>('/google-accounts/:email', async (request) => {
      const ctx = services.identity(request);
      requireOwner(ctx);
      const email = services.database.read((sql) => account_of(sql, request.params.email));
      return {
        disconnected: email,
        revoked_at_google: await tokens.disconnect(email, ctx.principal),
      };
    });

    app.get<{ Querystring: { account?: string; query?: string; max_results?: string } }>(
      '/gmail/search',
      async (request) => {
        known(request);
        const account = services.database.read((sql) => account_of(sql, request.query.account));
        const max = Math.min(Math.max(Number(request.query.max_results ?? 10) || 10, 1), 25);
        const token = await tokens.access_token(account);
        const list = await google.gmail(token, '/messages', {
          params: [
            ['q', request.query.query ?? ''],
            ['maxResults', String(max)],
          ],
        });
        const ids = Array.isArray(list.messages)
          ? list.messages.map((entry: any) => String(entry.id))
          : [];
        const messages = await Promise.all(
          ids.map(async (id) => {
            const message = await google.gmail(token, `/messages/${encodeURIComponent(id)}`, {
              params: [
                ['format', 'metadata'],
                ...['From', 'To', 'Subject', 'Date'].map(
                  (name) => ['metadataHeaders', name] as [string, string],
                ),
              ],
            });
            const headers = (message.payload as any)?.headers;
            return {
              message_id: id,
              thread_id: message.threadId ?? null,
              from: header(headers, 'From'),
              to: header(headers, 'To'),
              subject: header(headers, 'Subject'),
              date: header(headers, 'Date'),
              snippet: message.snippet ?? '',
              labels: message.labelIds ?? [],
            };
          }),
        );
        return { account, messages };
      },
    );

    app.get<{ Params: { message_id: string }; Querystring: { account?: string } }>(
      '/gmail/messages/:message_id',
      async (request) => {
        known(request);
        const account = services.database.read((sql) => account_of(sql, request.query.account));
        const token = await tokens.access_token(account);
        const message = await google.gmail(
          token,
          `/messages/${encodeURIComponent(request.params.message_id)}`,
          { params: [['format', 'full']] },
        );
        const payload = (message.payload ?? {}) as any;
        const headers = payload.headers;
        return {
          account,
          message_id: message.id,
          thread_id: message.threadId ?? null,
          from: header(headers, 'From'),
          to: header(headers, 'To'),
          cc: header(headers, 'Cc'),
          subject: header(headers, 'Subject'),
          date: header(headers, 'Date'),
          labels: message.labelIds ?? [],
          body: body_text(payload),
        };
      },
    );

    app.post('/gmail/send', async (request) => {
      known(request);
      const mail = services.database.read((sql) =>
        outgoing_mail(request.body, connected_addresses(sql)),
      );
      try {
        return { account: mail.account, to: mail.to, gmail_message_id: await send_mail(mail) };
      } catch (error) {
        // A Google server error does not prove that nothing went out.
        if (error instanceof google.GoogleRefusal && Number(error.detail.status) >= 500)
          throw new PlannerError(
            'send_outcome_unknown',
            `${error.message}. The mail may have gone out. Check the Sent folder before you send it again.`,
          );
        throw error;
      }
    });

    app.post('/gmail/mail-approvals', async (request) =>
      active_approvals().propose(services.identity(request), request.body),
    );
    app.post<{ Params: { approval_id: string } }>(
      '/mail-approvals/:approval_id/approve',
      async (request) => {
        requireOwner(services.identity(request));
        return active_approvals().decide(request.params.approval_id, true);
      },
    );
    app.post<{ Params: { approval_id: string } }>(
      '/mail-approvals/:approval_id/decline',
      async (request) => {
        requireOwner(services.identity(request));
        return active_approvals().decide(request.params.approval_id, false);
      },
    );
  };
}
