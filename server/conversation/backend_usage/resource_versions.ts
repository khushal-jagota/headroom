import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../../resource_versions/contracts.ts';
import type { BackendHttpRuntime } from '../snapshot/contracts.ts';
import { read_usage_accounts, usage_accounts_json } from './accounts.ts';

export const USAGE_ACCOUNTS_KEY = '/api/conversation/usage/accounts';
/**
 * Usage by account as a revisioned body. The revision covers the running refresh too, so each
 * screen reads again when an account starts or ends its check, and at no other time.
 */
export class UsageAccountResources implements ResourceProvider {
  private readonly runtime: Pick<BackendHttpRuntime, 'backend_state' | 'backend_ids'>;
  constructor(runtime: Pick<BackendHttpRuntime, 'backend_state' | 'backend_ids'>) {
    this.runtime = runtime;
  }
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (key !== USAGE_ACCOUNTS_KEY) return null;
    const body = usage_accounts_json(
      read_usage_accounts(sql, this.runtime.backend_state?.usage_refresh.view() ?? null),
      this.runtime.backend_ids,
    );
    const revision = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    return { revision, read: () => body };
  }
}
