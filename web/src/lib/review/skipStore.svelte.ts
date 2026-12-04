import { mergeSkips, parseSkips, sameSkips, skipKey, skipMarks, skipsFromWire, skipsToWire, stringifySkips, withSkip, limitSkips, type SkipList } from './skips';
import { reviewHistoryKey } from './return';
import { mutateJson } from '../mutate';
import { PlannerFetchError } from '../api';
import type { NavigationReviewItem } from '../navigation/contracts';
import type { ReviewSkipEntry, ReviewSkipsResponse } from '../../../../server/review_skips/contracts.ts';

/** The list each device kept before skips were shared. It is sent to the server once, then removed. */
const LOCAL_PREFIX = 'panels:review-skipped:';
/** The skips this browser made that the server has not accepted yet. */
const UNSENT_PREFIX = 'panels:review-skips-unsent:';
const NONE: SkipList = Object.freeze({});
const EMPTY: ReadonlyMap<string, NavigationReviewItem> = new Map();
/** Unsent skips nobody has touched for this long belong to a server that is gone. */
const ABANDONED_MS = 30 * 24 * 60 * 60 * 1000;
const RETRY_MS = [2_000, 5_000, 15_000, 60_000] as const;

/**
 * The owner's skipped cards on this page, for each server, named by the server's installation (the
 * desktop app can change servers). The server keeps the list that every device shares
 * (server/review_skips), and Review reads it as an ordinary query and hands it here (`received`).
 *
 * A skip goes into this browser's unsent skips first, which storage keeps, so a skip made offline
 * or before a refresh is not lost. It is sent at once and sent again after a failure. The server
 * merges, so a repeat or a skip from another device never makes a skip older. The list the page
 * shows is the server's list merged with the unsent skips. The server removes the skips of entries
 * that left Review, for every device.
 *
 * The first time this build opens a server, the list the browser kept before becomes unsent skips.
 */
class ReviewSkipStore {
  #server = new Map<string, SkipList>();
  #unsent = new Map<string, SkipList>();
  #lists = new Map<string, SkipList>();
  /** The server's list could not be read: Review goes on with the unsent skips. */
  #unreadable = new Set<string>();
  #sending = new Set<string>();
  #retries = new Map<string, { timer: ReturnType<typeof setTimeout> | null; attempt: number }>();
  /** The newest version of each card this page has loaded from the queue, by server. The queue loads one window at a time. */
  #known = new Map<string, Map<string, NavigationReviewItem>>();
  #version = $state(0);

  constructor() {
    if (typeof window !== 'undefined') window.addEventListener('storage', event => this.#fromOtherTab(event));
  }

  /** The skips for one server. Reactive: it changes when a skip is added, or the server's list arrives. */
  list(scope: string | null): SkipList {
    void this.#version;
    if (scope === null) return NONE;
    this.#open(scope);
    return this.#lists.get(scope) ?? NONE;
  }

  /** The server's list has been read, or could not be: Review can check its skips. Reactive. */
  ready(scope: string | null): boolean {
    void this.#version;
    return scope !== null && (this.#server.has(scope) || this.#unreadable.has(scope));
  }

  /** The server's list for this page's server. Unsent skips go out after it, so a page that was offline sends them now. */
  received(scope: string, entries: readonly ReviewSkipEntry[]): void {
    this.#open(scope);
    const list = skipsFromWire(entries);
    // The first list makes Review ready, even when it holds nothing and the shown list stays the same.
    const first = !this.#server.has(scope);
    if (!first && !this.#unreadable.has(scope) && sameSkips(this.#server.get(scope)!, list)) return this.#send(scope);
    this.#unreadable.delete(scope);
    this.#server.set(scope, list);
    this.#update(scope);
    if (first) this.#version += 1;
    this.#send(scope);
  }

  unreadable(scope: string): void {
    if (this.#server.has(scope) || this.#unreadable.has(scope)) return;
    this.#unreadable.add(scope);
    this.#version += 1;
  }

  skip(scope: string, item: NavigationReviewItem): void {
    this.#open(scope);
    this.#setUnsent(scope, withSkip(this.#unsent.get(scope) ?? NONE, item, Date.now()));
    this.#send(scope);
  }

  /** The cards the page has loaded so far, whichever window held them. Reactive. */
  known(scope: string | null): ReadonlyMap<string, NavigationReviewItem> {
    void this.#version;
    return (scope && this.#known.get(scope)) || EMPTY;
  }

  /** Cards the page loaded, in any window of the queue. */
  know(scope: string, items: readonly NavigationReviewItem[]): void {
    let known = this.#known.get(scope);
    if (!known) this.#known.set(scope, known = new Map());
    let changed = false;
    for (const item of items) {
      const key = skipKey(reviewHistoryKey(item));
      const before = known.get(key);
      if (!before || JSON.stringify(skipMarks(before)) !== JSON.stringify(skipMarks(item))) changed = true;
      known.set(key, item);
    }
    if (changed) this.#version += 1;
  }

  /** Reads the unsent skips once per server, and moves the list kept before skips were shared into them. */
  #open(scope: string): void {
    if (this.#unsent.has(scope)) return;
    let unsent = this.#read(UNSENT_PREFIX, scope) ?? NONE;
    const local = this.#read(LOCAL_PREFIX, scope);
    if (local && Object.keys(local).length) {
      unsent = limitSkips(mergeSkips(unsent, local), new Set());
      // The old list goes only once the unsent skips hold it.
      if (this.#write(UNSENT_PREFIX, scope, unsent)) this.#remove(LOCAL_PREFIX + scope);
    }
    this.#unsent.set(scope, unsent);
    this.#lists.set(scope, unsent);
    this.#forgetAbandoned(scope);
  }

  #setUnsent(scope: string, unsent: SkipList): void {
    unsent = limitSkips(unsent, new Set(this.#known.get(scope)?.keys()));
    if (sameSkips(this.#unsent.get(scope) ?? NONE, unsent)) return;
    this.#unsent.set(scope, unsent);
    this.#write(UNSENT_PREFIX, scope, unsent);
    this.#update(scope);
  }

  #update(scope: string): void {
    const next = mergeSkips(this.#server.get(scope) ?? NONE, this.#unsent.get(scope) ?? NONE);
    if (sameSkips(this.#lists.get(scope) ?? NONE, next)) return;
    this.#lists.set(scope, next);
    this.#version += 1;
  }

  /** Sends the unsent skips. Only the skips the server accepted leave them; a skip made meanwhile stays for the next send. */
  #send(scope: string): void {
    const sent = this.#unsent.get(scope) ?? NONE;
    if (this.#sending.has(scope) || !Object.keys(sent).length) return;
    this.#sending.add(scope);
    const retry = this.#retries.get(scope);
    if (retry?.timer) clearTimeout(retry.timer);
    mutateJson<ReviewSkipsResponse>('/api/review-skips', { method: 'POST', body: { entries: skipsToWire(sent) } })
      .then(response => {
        this.#retries.delete(scope);
        this.#server.set(scope, skipsFromWire(response.entries));
        this.#unreadable.delete(scope);
        this.#accepted(scope, sent);
      }, (error: unknown) => {
        // A refusal says these skips can never be saved, and a retry would be refused again.
        if (error instanceof PlannerFetchError && error.code !== 'timeout' && error.code !== 'network') return this.#accepted(scope, sent);
        const attempt = (this.#retries.get(scope)?.attempt ?? -1) + 1;
        this.#retries.set(scope, { attempt, timer: setTimeout(() => { this.#retries.get(scope)!.timer = null; this.#send(scope); }, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]) });
      })
      .finally(() => {
        this.#sending.delete(scope);
        if (!this.#retries.has(scope)) this.#send(scope);
      });
  }

  #accepted(scope: string, sent: SkipList): void {
    const unsent = this.#unsent.get(scope) ?? NONE;
    const left = Object.fromEntries(Object.entries(unsent).filter(([key, entry]) => !sent[key] || JSON.stringify(sent[key]) !== JSON.stringify(entry)));
    this.#unsent.set(scope, left);
    this.#write(UNSENT_PREFIX, scope, left);
    this.#update(scope);
  }

  #fromOtherTab(event: StorageEvent): void {
    // A null key is storage cleared. Every list is read again then.
    for (const scope of [...this.#unsent.keys()]) {
      if (event.key !== null && event.key !== UNSENT_PREFIX + scope) continue;
      this.#unsent.set(scope, this.#read(UNSENT_PREFIX, scope) ?? NONE);
      this.#update(scope);
    }
  }

  #read(prefix: string, scope: string): SkipList | null {
    try {
      return parseSkips(window.localStorage.getItem(prefix + scope));
    } catch { return null; }
  }

  #write(prefix: string, scope: string, list: SkipList): boolean {
    try {
      if (Object.keys(list).length) window.localStorage.setItem(prefix + scope, stringifySkips(list));
      else window.localStorage.removeItem(prefix + scope);
      return true;
    } catch { return false; /* The skips stay in this page for the visit. */ }
  }

  #remove(key: string): void {
    try { window.localStorage.removeItem(key); } catch { /* A list that stays does no harm. */ }
  }

  /** Removes the saved lists of other servers that have gone untouched for a long time. */
  #forgetAbandoned(scope: string): void {
    try {
      const storage = window.localStorage;
      for (let index = storage.length - 1; index >= 0; index -= 1) {
        const key = storage.key(index);
        const prefix = [LOCAL_PREFIX, UNSENT_PREFIX].find(candidate => key?.startsWith(candidate));
        if (!key || !prefix || key === prefix + scope) continue;
        const newest = Math.max(0, ...Object.values(parseSkips(storage.getItem(key))).map(entry => entry.at));
        if (Date.now() - newest > ABANDONED_MS) storage.removeItem(key);
      }
    } catch { /* A list that stays does no harm. */ }
  }
}

export const reviewSkips = new ReviewSkipStore();
