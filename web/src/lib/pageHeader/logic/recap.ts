/** When an empty recap stops being awaited, in Unix milliseconds. Null when nobody asked. */
export function recapAwaitedUntil(
  recap: string,
  requestedAtSeconds: number | null,
  limitMs: number
): number | null {
  if (recap.trim() || requestedAtSeconds === null) return null;
  return requestedAtSeconds * 1000 + limitMs;
}

export function recapAgeText(updatedAtSeconds: number, nowMs: number): string {
  const minutes = Math.floor((nowMs / 1000 - updatedAtSeconds) / 60);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}
