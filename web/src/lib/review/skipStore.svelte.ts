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

// A tab can write before it hears about another tab's skip. Give each target its own key.
function storagePrefix(scope: string): string {
  return UNSENT_PREFIX + encodeURIComponent(scope) + ':';
}

function saveSkip(scope: string, key: string, entry: ReviewSkipEntry): ReviewSkipEntry {
  const name = storagePrefix(scope) + key;
  const held = parseSkips(window.localStorage.getItem(name))[key];
  const next = held ? merge_entry(held, entry) : entry;
  window.localStorage.setItem(name, stringifySkips({ [key]: next }));
  return next;
}

// Another tab can advance a target while our request is in flight.
function removeIfUnchanged(name: string, value: string): void {
  try {
    if (window.localStorage.getItem(name) === value) window.localStorage.removeItem(name);
  } catch {
    // The in-memory list still works.
  }
}

function removeSkip(scope: string, key: string, entry: ReviewSkipEntry): void {
  removeIfUnchanged(storagePrefix(scope) + key, stringifySkips({ [key]: entry }));
}

function limitedPending(scope: string, list: SkipList): SkipList {
  const next = limitSkips(list);
  if (next !== list) {
    for (const [key, entry] of Object.entries(list))
      if (!next[key]) removeSkip(scope, key, entry);
  }
  return next;
}

/**
 * Persists and flushes unsent Review skips for one server installation.
 *
 * The server evaluates all accepted skips directly on `GET /api/review/queue`. This store only
 * buffers skips made while offline or in flight so they survive reloads and retry automatically.
 */
class ReviewSkipStore {
  #unsent = new Map<string, SkipList>();
  // Send the previous version's list in the first batch. No extra storage is needed to upgrade.
  #previousLists = new Map<string, string>();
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
    let next = held ? merge_entry(held, entry) : entry;
    try {
      next = saveSkip(scope, key, next);
    } catch {
      // When storage is blocked, the skip lasts for this visit.
    }
    this.#setUnsent(scope, { ...unsent, [key]: next });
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
    this.#unsent.set(scope, this.#load(scope));
  }

  #setUnsent(scope: string, unsent: SkipList): void {
    const next = limitedPending(scope, unsent);
    if (sameSkips(this.#unsent.get(scope) ?? NONE, next)) return;
    this.#unsent.set(scope, next);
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
    const previous = this.#previousLists.get(scope);
    if (previous) {
      removeIfUnchanged(UNSENT_PREFIX + scope, previous);
      this.#previousLists.delete(scope);
    }
    const unsent = this.#unsent.get(scope) ?? NONE;
    const left = { ...unsent };
    for (const [key, entry] of Object.entries(sent)) {
      if (JSON.stringify(unsent[key]) !== JSON.stringify(entry)) continue;
      removeSkip(scope, key, entry);
      delete left[key];
    }
    this.#setUnsent(scope, left);
  }

  #fromOtherTab(event: StorageEvent): void {
    for (const [scope, unsent] of this.#unsent) {
      if (event.key === null) {
        this.#setUnsent(scope, this.#load(scope));
        continue;
      }
      const prefix = storagePrefix(scope);
      if (!event.key.startsWith(prefix)) continue;
      const key = event.key.slice(prefix.length);
      try {
        // Read the latest value, as another write can precede delivery of this event.
        const entry = parseSkips(window.localStorage.getItem(event.key))[key];
        const next = { ...unsent };
        if (entry) next[key] = entry;
        else delete next[key];
        this.#setUnsent(scope, next);
      } catch {
        // Keep this tab's skips when storage is blocked.
      }
    }
  }

  #load(scope: string): SkipList {
    const list: SkipList = {};
    const prefix = storagePrefix(scope);
    try {
      const storage = window.localStorage;
      const oldKey = UNSENT_PREFIX + scope;
      const previous = storage.getItem(oldKey);
      if (previous) this.#previousLists.set(scope, previous);
      Object.assign(list, parseSkips(previous));
      const otherServers = new Map<string, { newest: number; keys: string[] }>();
      for (let index = 0; index < storage.length; index += 1) {
        const name = storage.key(index);
        if (!name?.startsWith(UNSENT_PREFIX) || name === oldKey) continue;
        const entries = parseSkips(storage.getItem(name));
        if (name.startsWith(prefix)) {
          const key = name.slice(prefix.length);
          const entry = entries[key];
          if (entry) list[key] = list[key] ? merge_entry(list[key], entry) : entry;
          continue;
        }
        const server = name.slice(UNSENT_PREFIX.length).split(':', 1)[0]!;
        const group = otherServers.get(server) ?? { newest: 0, keys: [] };
        group.keys.push(name);
        group.newest = Math.max(group.newest, ...Object.values(entries).map((entry) => entry.at));
        otherServers.set(server, group);
      }
      for (const { newest, keys } of otherServers.values()) {
        if (Date.now() - newest > ABANDONED_MS)
          for (const key of keys) storage.removeItem(key);
      }
    } catch {
      // Storage errors leave the current session working.
    }
    return limitedPending(scope, list);
  }
}

export const reviewSkips = new ReviewSkipStore();
