/**
 * The one line every screen says about a backend card: its account, its version where the
 * screen shows one, and when its machine last answered. A read that failed since then gets a
 * plain sentence that names the machine, so an old card never passes for a fresh one.
 */

export type BackendCardRefreshFailure = Readonly<{ failed_at: string; reason: string }>;

const sameDay = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const otherDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** "14:02" today, "Nov 29, 14:02" before today, in the viewer's time zone. */
export function cardReadTime(value: string, now: number = Date.now()): string {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value;
  return instant.toDateString() === new Date(now).toDateString() ? sameDay.format(instant) : otherDay.format(instant);
}

/** "new@example.com · 0.150.0 · Read at 14:02", leaving out what the card does not know. */
export function cardLine(parts: Readonly<{ account: string | null; version?: string | null; readAt: string | null | undefined }>, now?: number): string {
  return [parts.account, parts.version, parts.readAt ? `Read at ${cardReadTime(parts.readAt, now)}` : null]
    .filter((part): part is string => Boolean(part)).join(" · ");
}

/** "Codex on Mac 1 could not be read just now. Showing the reading from 14:02." */
export function cardFailureSentence(backendLabel: string, machineName: string, readAt: string | null | undefined, now?: number): string {
  const shown = readAt ? `Showing the reading from ${cardReadTime(readAt, now)}.` : "No reading yet.";
  return `${backendLabel} on ${machineName} could not be read just now. ${shown}`;
}
