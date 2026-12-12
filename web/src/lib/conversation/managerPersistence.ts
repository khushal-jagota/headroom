/** Open drafts and unsent messages saved before the Manager key changed. */
export function previousManagerKey(key: string): string {
  return key.replace(/^owner:manager:/, "owner:sprint-item:");
}

/** Use the alias supplied by the workspace read to recover this Manager's tab state. */
export function managerConversationKey(id: string, previousId?: string): string {
  const key = `owner:manager:${id}`;
  if (!previousId) return key;
  const previous = `owner:manager:${previousId}`;
  const prefixes = [
    "panels:composer-draft:",
    "panels:composer-local-sends:",
    "panels:composer-local-sends:video:",
    "panels.conversation.outgoing.",
    "panels.sent-messages.",
  ];
  try {
    const storage = window.sessionStorage;
    for (const prefix of prefixes) {
      if (storage.getItem(prefix + key) !== null) continue;
      for (const source of [previous, previousManagerKey(previous)]) {
        const saved = storage.getItem(prefix + source);
        if (saved === null) continue;
        // The value can point to an IndexedDB record under its original key.
        storage.setItem(prefix + key, saved);
        storage.removeItem(prefix + source);
        break;
      }
    }
  } catch { /* Leave the prior value available if the tab cannot store its replacement. */ }
  return key;
}

export function readConversationSessionValue(prefix: string, key: string): string | null {
  const current = window.sessionStorage.getItem(prefix + key);
  const previous = previousManagerKey(key);
  if (previous === key || current !== null) return current;
  const saved = window.sessionStorage.getItem(prefix + previous);
  if (saved !== null) {
    try {
      window.sessionStorage.setItem(prefix + key, saved);
      window.sessionStorage.removeItem(prefix + previous);
    } catch { /* The previous value is still available when storage is full. */ }
  }
  return saved;
}
