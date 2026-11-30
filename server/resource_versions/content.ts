import { createHash } from 'node:crypto';
import type { ResourceSnapshot } from './contracts.ts';

/**
 * A snapshot whose revision is a digest of what the screen shows.
 *
 * For a body built from facts that have no stored revision, or that move partly in memory.
 * The revision check builds the body to compare it, so this suits cheap bodies only. It still
 * saves the transfer and the screen's work when nothing moved. `shown` names the facts that
 * decide the revision, when the body carries facts that move with no announced change.
 */
export function content_snapshot(body: unknown, shown: unknown = body): ResourceSnapshot {
  const revision = createHash('sha256').update(JSON.stringify(shown)).digest('hex');
  return { revision, read: () => body };
}
