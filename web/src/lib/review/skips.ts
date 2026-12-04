import type { ReviewSkipEntry, ReviewSkipMarks } from '../../../../server/review_skips/contracts.ts';
import type { ReviewHistoryKey } from '../navigation/contracts';

/**
 * Storage and wire helpers for unsent offline Review skips.
 *
 * The server evaluates skips against live Review items (`GET /api/review/queue`) and stamps every
 * skip mark. The browser only persists skips that have not reached `POST /api/review-skips` yet.
 */
export type SkipMarks = ReviewSkipMarks;
export type SkipList = Record<string, ReviewSkipEntry>;

/** The most skips one write sends. */
export const SKIP_LIMIT = 500;
const STORED_VERSION = 1;

export function skipKey(key: ReviewHistoryKey): string {
  return JSON.stringify([key.kind, key.id]);
}

/** Keeps the newest `limit` unsent skips. */
export function limitSkips(list: SkipList, limit = SKIP_LIMIT): SkipList {
  const entries = Object.entries(list);
  if (entries.length <= limit) return list;
  return Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, limit));
}

/** What storage holds. Anything invalid reads as no unsent skips and never throws. */
export function parseSkips(raw: string | null): SkipList {
  try {
    const value: unknown = JSON.parse(raw ?? 'null');
    if (!isObject(value) || value.version !== STORED_VERSION || !isObject(value.entries)) return {};
    const list: SkipList = {};
    for (const [key, entry] of Object.entries(value.entries)) {
      const parsedKey = readKey(key);
      const marks = isObject(entry) ? readMarks(entry.marks) : null;
      if (parsedKey && marks && isObject(entry) && number(entry.at)) {
        list[key] = {
          kind: parsedKey.kind,
          id: parsedKey.id,
          marks,
          at: entry.at,
          whole: entry.whole !== false,
        };
      }
    }
    return limitSkips(list);
  } catch {
    return {};
  }
}

export function stringifySkips(list: SkipList): string {
  return JSON.stringify({ version: STORED_VERSION, entries: list });
}

export function sameSkips(left: SkipList, right: SkipList): boolean {
  return stringifySkips(left) === stringifySkips(right);
}

export function skipsToWire(list: SkipList): ReviewSkipEntry[] {
  return Object.keys(list)
    .sort()
    .map((key) => list[key]!);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const number = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function readKey(key: string): ReviewHistoryKey | null {
  try {
    const [kind, id] = JSON.parse(key) as [unknown, unknown];
    if ((kind === 'ticket' || kind === 'conversation') && typeof id === 'string' && id)
      return { kind, id };
    return null;
  } catch {
    return null;
  }
}

function readMarks(value: unknown): SkipMarks | null {
  if (!isObject(value) || !isObject(value.messages) || !isObject(value.asks)) return null;
  const messages = Object.entries(value.messages);
  const asks = Object.entries(value.asks);
  if (
    !messages.every(([, sequence]) => sequence === null || number(sequence)) ||
    !asks.every(([, raised]) => number(raised))
  )
    return null;
  const proposal = value.proposal;
  if (
    proposal !== null &&
    !(
      isObject(proposal) &&
      typeof proposal.identity === 'string' &&
      Array.isArray(proposal.order) &&
      proposal.order.length === 2 &&
      proposal.order.every(number)
    )
  )
    return null;
  return {
    proposal: proposal as SkipMarks['proposal'],
    messages: Object.fromEntries(messages) as SkipMarks['messages'],
    asks: Object.fromEntries(asks) as SkipMarks['asks'],
  };
}
