/** Google's sign-in and Gmail HTTP endpoints. No token leaves this file except to Google. */
import { PlannerError } from '../core/contracts.ts';

/** Read mail and send mail, nothing else. */
export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
] as const;
const CONSENT_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL_URL = 'https://gmail.googleapis.com/gmail/v1/users/me';
/** Short enough that a renewal and a call fit inside a machine's 20 second read limit. */
const REQUEST_LIMIT_MS = 8_000;

export interface GoogleClient {
  client_id: string;
  client_secret: string;
}
export interface GrantedTokens {
  access_token: string;
  expires_at_ms: number;
  refresh_token: string | null;
  scope: string;
}

/** A Google refusal. The message is Google's own error code, never a token. */
export class GoogleRefusal extends PlannerError {
  constructor(status: number, google_error: string) {
    super(
      status === 401 || google_error === 'invalid_grant'
        ? 'google_sign_in_needed'
        : 'google_refused',
      `Google refused the request: ${google_error} (HTTP ${status})`,
      { status, google_error },
    );
  }
}

export function consent_url(
  client: GoogleClient,
  values: { redirect_uri: string; state: string; code_challenge: string },
): string {
  const url = new URL(CONSENT_URL);
  url.search = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: values.redirect_uri,
    response_type: 'code',
    scope: GMAIL_SCOPES.join(' '),
    access_type: 'offline',
    // Ask every time, so Google always returns a long-lived token.
    prompt: 'consent',
    state: values.state,
    code_challenge: values.code_challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

async function google_json(response: Response): Promise<Record<string, unknown>> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    /* Google's error pages are not always JSON. */
  }
  const value = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  if (!response.ok) {
    const error = value.error;
    const code =
      typeof error === 'string'
        ? error
        : error && typeof error === 'object' && typeof (error as any).status === 'string'
          ? String((error as any).status)
          : 'unknown';
    throw new GoogleRefusal(response.status, code);
  }
  return value;
}

function token_result(value: Record<string, unknown>, now_ms: number): GrantedTokens {
  if (typeof value.access_token !== 'string' || typeof value.expires_in !== 'number')
    throw new GoogleRefusal(502, 'malformed_token_response');
  return {
    access_token: value.access_token,
    expires_at_ms: now_ms + value.expires_in * 1000,
    refresh_token: typeof value.refresh_token === 'string' ? value.refresh_token : null,
    scope: typeof value.scope === 'string' ? value.scope : '',
  };
}

async function post_form(url: string, form: Record<string, string>): Promise<Response> {
  return await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
  });
}

export async function exchange_code(
  client: GoogleClient,
  values: { code: string; redirect_uri: string; code_verifier: string },
): Promise<GrantedTokens> {
  const response = await post_form(TOKEN_URL, {
    grant_type: 'authorization_code',
    code: values.code,
    redirect_uri: values.redirect_uri,
    code_verifier: values.code_verifier,
    client_id: client.client_id,
    client_secret: client.client_secret,
  });
  return token_result(await google_json(response), Date.now());
}

export async function refresh(client: GoogleClient, refresh_token: string): Promise<GrantedTokens> {
  const response = await post_form(TOKEN_URL, {
    grant_type: 'refresh_token',
    refresh_token,
    client_id: client.client_id,
    client_secret: client.client_secret,
  });
  return token_result(await google_json(response), Date.now());
}

/** Revoking the long-lived token ends the whole grant at Google. */
export async function revoke(token: string): Promise<void> {
  const response = await post_form(REVOKE_URL, { token });
  // Google answers 400 invalid_token for a grant that is already gone.
  if (response.status === 400) return;
  await google_json(response);
}

export async function gmail(
  access_token: string,
  path: string,
  init: { method?: 'GET' | 'POST'; params?: [string, string][]; json?: unknown } = {},
): Promise<Record<string, unknown>> {
  const url = new URL(GMAIL_URL + path);
  for (const [key, value] of init.params ?? []) url.searchParams.append(key, value);
  const response = await fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${access_token}`,
      ...(init.json === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
    signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
  });
  return await google_json(response);
}
