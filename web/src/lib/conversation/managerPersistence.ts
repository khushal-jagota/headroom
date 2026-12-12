/** Open drafts and unsent messages saved before the Manager key changed. */
export function previousManagerKey(key: string): string {
  return key.replace(/^owner:manager:/, "owner:sprint-item:");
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
