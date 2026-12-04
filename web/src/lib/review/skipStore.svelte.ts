import type {
  ReviewSkipEntry,
  ReviewSkipMarks,
  ReviewSkipsResponse,
} from '../../../../server/review_skips/contracts.ts';
import { merge_entry } from '../../../../server/review_skips/logic/marks.ts';
import { PlannerFetchError } from '../api';
import { mutateJson } from '../mutate';
import {
  limitSkips,
  parseSkips,
  sameSkips,
  skipKey,
  skipsToWire,
  stringifySkips,
  type SkipList,
} from './skips';

/** The skips this browser made that the server has not accepted yet. */
const UNSENT_PREFIX = 'panels:review-skips-unsent:';
const NONE: SkipList = Object.freeze({});
/** Unsent skips nobody touched for this long belong to a server that is gone. */
const ABANDONED_MS = 30 * 24 * 60 * 60 * 1000;
const RETRY_MS = [2_000, 5_000, 15_000, 60_000] as const;

/**
 * Persists and flushes unsent Review skips for one server installation.
 *
 * The server evaluates all accepted skips directly on `GET /api/review/queue`. This store only
 * buffers skips made while offline or in flight so they survive reloads and retry automatically.
 */
class ReviewSkipStore {
  #unsent = new Map<string, SkipList>();
  #sending = new Set<string>();
  #retries = new Map<string, { timer: ReturnType<typeof setTimeout> | null; attempt: number }>();
  #version = $state(0);
  /** Skips the server accepted that the last queue read may not show yet. Memory only. */
  #confirmed = new Map<string, SkipList>();

  constructor() {
    if (typeof window !== 'undefined')
      window.addEventListener('storage', (event) => this.#fromOtherTab(event));
  }

  /** Unsent skips for one server installation. Reactive. */
  pending(scope: string | null): SkipList {
    void this.#version;
    if (scope === null) return NONE;
    this.#open(scope);
    return this.#unsent.get(scope) ?? NONE;
  }

  /** Queues a server-stamped skip mark and sends it to `POST /api/review-skips`. */
  skip(
    scope: string,
    target: { kind: 'ticket' | 'conversation'; id: string; marks: ReviewSkipMarks },
  ): void {
    this.#open(scope);
    const key = skipKey({ kind: target.kind, id: target.id });
    const entry: ReviewSkipEntry = {
      kind: target.kind,
      id: target.id,
      marks: target.marks,
      at: Date.now(),
      whole: true,
    };
    const unsent = this.#unsent.get(scope) ?? NONE;
    // Two cards can share one entry (a conversation's message and its ask), so an unsent skip
    // merges with the one already waiting rather than replacing it.
    const held = unsent[key];
    const next = limitSkips({ ...unsent, [key]: held ? merge_entry(held, entry) : entry });
    this.#setUnsent(scope, next);
    this.#send(scope);
  }

  /**
   * What Review hides locally: unsent skips, and accepted skips that the queue may not show yet.
   * Without the second, a card counts as new between the server's answer and the next queue read.
   * Reactive.
   */
  mask(scope: string | null): SkipList {
    const unsent = this.pending(scope);
    const confirmed = scope === null ? NONE : (this.#confirmed.get(scope) ?? NONE);
    if (!Object.keys(confirmed).length) return unsent;
    const merged: SkipList = { ...confirmed };
    for (const [key, entry] of Object.entries(unsent))
      merged[key] = merged[key] ? merge_entry(merged[key], entry) : entry;
    return merged;
  }

  /** Forgets accepted skips that a queue read now shows, or that no longer apply. */
  settle(scope: string, caughtUp: (entry: ReviewSkipEntry) => boolean): void {
    const confirmed = this.#confirmed.get(scope);
    if (!confirmed) return;
    const left = Object.fromEntries(Object.entries(confirmed).filter(([, entry]) => !caughtUp(entry)));
    if (Object.keys(left).length === Object.keys(confirmed).length) return;
    if (Object.keys(left).length) this.#confirmed.set(scope, left);
    else this.#confirmed.delete(scope);
    this.#version += 1;
  }

  /** Attempts to flush any queued offline skips for `scope` now. */
  flush(scope: string | null): void {
    if (scope === null) return;
    this.#open(scope);
    this.#send(scope);
  }

  #open(scope: string): void {
    if (this.#unsent.has(scope)) return;
    const unsent = this.#read(scope) ?? NONE;
    this.#unsent.set(scope, unsent);
    this.#forgetAbandoned(scope);
  }

  #setUnsent(scope: string, unsent: SkipList): void {
    if (sameSkips(this.#unsent.get(scope) ?? NONE, unsent)) return;
    this.#unsent.set(scope, unsent);
    this.#write(scope, unsent);
    this.#version += 1;
  }

  #send(scope: string): void {
    const sent = this.#unsent.get(scope) ?? NONE;
    if (this.#sending.has(scope) || !Object.keys(sent).length) return;
    this.#sending.add(scope);
    const retry = this.#retries.get(scope);
    if (retry?.timer) clearTimeout(retry.timer);
    mutateJson<ReviewSkipsResponse>('/api/review-skips', {
      method: 'POST',
      body: { entries: skipsToWire(sent) },
    })
      .then(
        () => {
          this.#retries.delete(scope);
          const confirmed = { ...(this.#confirmed.get(scope) ?? NONE) };
          for (const [key, entry] of Object.entries(sent))
            confirmed[key] = confirmed[key] ? merge_entry(confirmed[key], entry) : entry;
          this.#confirmed.set(scope, confirmed);
          this.#accepted(scope, sent);
        },
        (error: unknown) => {
          // A server refusal says these skips can never be saved, so drop them.
          if (error instanceof PlannerFetchError && error.code !== 'timeout' && error.code !== 'network')
            return this.#accepted(scope, sent);
          const attempt = (this.#retries.get(scope)?.attempt ?? -1) + 1;
          this.#retries.set(scope, {
            attempt,
            timer: setTimeout(() => {
              this.#retries.get(scope)!.timer = null;
              this.#send(scope);
            }, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]),
          });
        },
      )
      .finally(() => {
        this.#sending.delete(scope);
        if (!this.#retries.has(scope)) this.#send(scope);
      });
  }

  #accepted(scope: string, sent: SkipList): void {
    const unsent = this.#unsent.get(scope) ?? NONE;
    const left = Object.fromEntries(
      Object.entries(unsent).filter(
        ([key, entry]) => !sent[key] || JSON.stringify(sent[key]) !== JSON.stringify(entry),
      ),
    );
    this.#setUnsent(scope, left);
  }

  #fromOtherTab(event: StorageEvent): void {
    for (const scope of [...this.#unsent.keys()]) {
      if (event.key !== null && event.key !== UNSENT_PREFIX + scope) continue;
      const next = this.#read(scope) ?? NONE;
      if (sameSkips(this.#unsent.get(scope) ?? NONE, next)) continue;
      this.#unsent.set(scope, next);
      this.#version += 1;
    }
  }

  #read(scope: string): SkipList | null {
    try {
      return parseSkips(window.localStorage.getItem(UNSENT_PREFIX + scope));
    } catch {
      return null;
    }
  }

  #write(scope: string, list: SkipList): boolean {
    try {
      if (Object.keys(list).length)
        window.localStorage.setItem(UNSENT_PREFIX + scope, stringifySkips(list));
      else window.localStorage.removeItem(UNSENT_PREFIX + scope);
      return true;
    } catch {
      return false;
    }
  }

  #forgetAbandoned(scope: string): void {
    try {
      const storage = window.localStorage;
      for (let index = storage.length - 1; index >= 0; index -= 1) {
        const key = storage.key(index);
        if (!key || !key.startsWith(UNSENT_PREFIX) || key === UNSENT_PREFIX + scope) continue;
        const newest = Math.max(
          0,
          ...Object.values(parseSkips(storage.getItem(key))).map((entry) => entry.at),
        );
        if (Date.now() - newest > ABANDONED_MS) storage.removeItem(key);
      }
    } catch {
      /* Storage errors leave the current session working. */
    }
  }
}

export const reviewSkips = new ReviewSkipStore();
