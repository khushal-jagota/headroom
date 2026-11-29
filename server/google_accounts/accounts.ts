/**
 * Google logins live in the sealed credential store, one entry per account. Only this home
 * renews them, and it keeps each short-lived access token in memory only.
 */
import type { Principal } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import * as credential_actions from '../credentials/actions.ts';
import * as credential_data from '../credentials/data.ts';
import { DatabaseCredentialResolver, FileCredentialCipher } from '../credentials/store.ts';
import type { GoogleClient, GrantedTokens } from './google.ts';
import * as google from './google.ts';

/** The owner's own Google Cloud sign-in client: fields client_id and client_secret. */
export const GOOGLE_CLIENT_CREDENTIAL = 'google_oauth_client';
/** One login per account: fields email, refresh_token and scope. */
export const GOOGLE_LOGIN_PREFIX = 'google_login_';
/** Renew a little before Google's stated expiry. */
const EXPIRY_MARGIN_MS = 60_000;

/** The credentials that hold Google logins. No script may resolve them. */
export function is_google_login_credential(name: string): boolean {
  return name === GOOGLE_CLIENT_CREDENTIAL || name.startsWith(GOOGLE_LOGIN_PREFIX);
}

export interface GoogleAccount {
  email: string;
  connected_at: number;
}

function fields(sql: ReadSql, key_path: string, name: string): Record<string, string> | null {
  if (credential_data.find_metadata(sql, { scheme: 'local', name }) === null) return null;
  const resolver = new DatabaseCredentialResolver(sql, new FileCredentialCipher(key_path, true));
  const secret = resolver.resolve({ scheme: 'local', name }).secret;
  if (secret.kind !== 'fields')
    throw new PlannerError('validation', `credential ${name} must hold named fields`);
  return secret.fields;
}

export function read_client(sql: ReadSql, key_path: string): GoogleClient {
  const value = fields(sql, key_path, GOOGLE_CLIENT_CREDENTIAL);
  if (value === null || !value.client_id || !value.client_secret)
    throw new PlannerError(
      'google_client_missing',
      `save the Google sign-in client as the credential ${GOOGLE_CLIENT_CREDENTIAL}, with the fields client_id and client_secret`,
    );
  return { client_id: value.client_id, client_secret: value.client_secret };
}

export function list_accounts(sql: ReadSql): GoogleAccount[] {
  return credential_data.list_metadata_by_name_prefix(sql, GOOGLE_LOGIN_PREFIX).map((metadata) => ({
    email: metadata.reference.name.slice(GOOGLE_LOGIN_PREFIX.length),
    connected_at: metadata.created_at,
  }));
}

export function connected_addresses(sql: ReadSql): string[] {
  return list_accounts(sql).map((account) => account.email);
}

function refresh_token(sql: ReadSql, key_path: string, email: string): string {
  const value = fields(sql, key_path, GOOGLE_LOGIN_PREFIX + email);
  if (value === null || !value.refresh_token)
    throw new PlannerError('not_found', `no Google account ${email} is connected`);
  return value.refresh_token;
}

/** Save a new login, or replace the login of an account that signs in again. */
export function save_login(
  tx: TransactionSql,
  values: { email: string; refresh_token: string; scope: string },
  options: { principal: Principal; now: number; key_path: string },
): void {
  const reference = { scheme: 'local' as const, name: GOOGLE_LOGIN_PREFIX + values.email };
  const secret = {
    kind: 'fields' as const,
    fields: { email: values.email, refresh_token: values.refresh_token, scope: values.scope },
  };
  const existing = credential_data.find_metadata(tx, reference);
  if (existing === null)
    credential_actions.create_credential_in_transaction(
      tx,
      { reference, auth_kind: 'fields', secret },
      options,
    );
  else
    credential_actions.replace_credential_in_transaction(
      tx,
      existing.id,
      secret,
      existing.revision,
      options,
    );
}

export class GoogleAccessTokens {
  readonly #database: Database;
  readonly #key_path: string;
  readonly #tokens = new Map<string, { token: string; expires_at_ms: number }>();
  readonly #renewals = new Map<string, Promise<string>>();

  constructor(database: Database, key_path: string) {
    this.#database = database;
    this.#key_path = key_path;
  }

  /** Keep the token that the sign-in itself returned, so the first call needs no renewal. */
  remember(email: string, granted: GrantedTokens): void {
    this.#tokens.set(email, { token: granted.access_token, expires_at_ms: granted.expires_at_ms });
  }

  forget(email: string): void {
    this.#tokens.delete(email);
  }

  /** One renewal per account at a time, however many agents ask together. */
  async access_token(email: string): Promise<string> {
    const cached = this.#tokens.get(email);
    if (cached && cached.expires_at_ms - EXPIRY_MARGIN_MS > Date.now()) return cached.token;
    const running = this.#renewals.get(email);
    if (running) return await running;
    const renewal = (async () => {
      const { client, token } = this.#database.read((sql) => ({
        client: read_client(sql, this.#key_path),
        token: refresh_token(sql, this.#key_path, email),
      }));
      const granted = await google.refresh(client, token);
      this.remember(email, granted);
      return granted.access_token;
    })();
    this.#renewals.set(email, renewal);
    try {
      return await renewal;
    } finally {
      this.#renewals.delete(email);
    }
  }

  /**
   * Delete the stored login, and revoke the grant at Google. The login goes even when Google
   * cannot be reached, and the answer says whether the grant was revoked.
   */
  async disconnect(email: string, principal: Principal): Promise<boolean> {
    credential_actions.require_plaintext_owner(principal);
    const token = this.#database.read((sql) => refresh_token(sql, this.#key_path, email));
    let revoked = true;
    try {
      await google.revoke(token);
    } catch (error) {
      console.error(
        'Google did not confirm the revoke',
        email,
        error instanceof Error ? error.message : error,
      );
      revoked = false;
    }
    this.forget(email);
    this.#database.write((tx) => {
      const metadata = credential_data.find_metadata(tx, {
        scheme: 'local',
        name: GOOGLE_LOGIN_PREFIX + email,
      });
      if (metadata !== null) credential_actions.delete_credential(tx, metadata.id);
    });
    return revoked;
  }
}
