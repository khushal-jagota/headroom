/** A Mac app restart starts a new session, and session storage does not survive it. These keys hold
 *  typed drafts, unsent messages, saved fields, and the ids that find saved writes and attachments
 *  in IndexedDB. No credential enters them: the field capture skips passwords and credential requests. */
const KEPT_PREFIXES = [
  "panels:composer-draft:",
  "panels:composer-local-sends:",
  "panels.conversation.outgoing.",
  "panels.sent-messages.",
  "panels.update-fields:",
  "panels.update-recovery:",
  "panels.update-session:",
  "panels.attachment-update-session:",
] as const;
/** Set beside the copy. A tab that still holds it reloaded without a restart. */
const PENDING_KEY = "panels.update-restart-pending";
/** Matches the Mac app's limit on one confirmation. An older copy belongs to no update. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface RestartCopy { scope: string; savedAt: number; entries: [string, string][] }
export interface RestartCopyStore {
  put(copy: RestartCopy): Promise<void>;
  take(scope: string): Promise<RestartCopy | null>;
}

/** Copy the session's edits to durable storage before the Mac app restarts. A failure throws, and
 *  the caller keeps the workspace open. */
export async function keepForRestart(session: Storage, store: RestartCopyStore, scope: string, now = Date.now()): Promise<void> {
  const entries: [string, string][] = [];
  for (let index = 0; index < session.length; index++) {
    const key = session.key(index);
    const value = key === null ? null : session.getItem(key);
    if (key !== null && value !== null && KEPT_PREFIXES.some(prefix => key.startsWith(prefix))) entries.push([key, value]);
  }
  // The mark comes first: a reload in this session must never take a copy as its own.
  session.setItem(PENDING_KEY, String(now));
  await store.put({ scope, savedAt: now, entries });
}

/** The update did not restart the app. Its copy would return edits that this session has since sent or cleared. */
export async function discardRestartCopy(session: Storage, store: RestartCopyStore, scope: string): Promise<void> {
  session.removeItem(PENDING_KEY);
  await store.take(scope);
}

/** Read the copy once. Only a new session takes it, and it never replaces a value the session holds. */
export async function restoreAfterRestart(session: Storage, store: RestartCopyStore, scope: string, now = Date.now()): Promise<number> {
  const copy = await store.take(scope);
  const sameSession = session.getItem(PENDING_KEY) !== null;
  session.removeItem(PENDING_KEY);
  if (!copy || sameSession || now - copy.savedAt < 0 || now - copy.savedAt >= MAX_AGE_MS) return 0;
  let restored = 0;
  for (const [key, value] of copy.entries) {
    if (!KEPT_PREFIXES.some(prefix => key.startsWith(prefix)) || session.getItem(key) !== null) continue;
    session.setItem(key, value);
    restored++;
  }
  return restored;
}

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("panels-update-restart", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("copies", { keyPath: "scope" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The copy lives in the app origin's IndexedDB, which the Mac app keeps across a restart. */
export const indexedRestartCopies: RestartCopyStore = {
  async put(copy) {
    const db = await database();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("copies", "readwrite", { durability: "strict" });
        transaction.objectStore("copies").put(copy);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
  },
  async take(scope) {
    const db = await database();
    try {
      return await new Promise<RestartCopy | null>((resolve, reject) => {
        const transaction = db.transaction("copies", "readwrite");
        const store = transaction.objectStore("copies");
        const request = store.get(scope);
        request.onsuccess = () => { if (request.result) store.delete(scope); };
        transaction.oncomplete = () => resolve((request.result as RestartCopy | undefined) ?? null);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
  },
};
