import type { CredentialRequestRowBody } from './view/contracts';

/** A pane owns these drafts only in memory. Lens changes can remount its rows. */
export class CredentialRequestDraft {
  name = $state('');
  secret = $state('');
  revealed = $state(false);
  helpOpen = $state(false);
  busy = $state(false);
  error = $state('');
  invalid = $state<'name' | 'secret' | null>(null);
  saveFailed = $state(false);
  stale = $state(false);
  reviewed = $state(false);
  local = $state<CredentialRequestRowBody | null>(null);
  /** A fields request's values by field name. A file field holds the file's text. */
  fields = $state<Record<string, string>>({});
  /** The chosen file's name for each file field, shown in place of its text. */
  files = $state<Record<string, string>>({});
  constructor(name: string) { this.name = name; }
  /** Forget every entered secret value. */
  clearSecret(): void { this.secret = ''; this.fields = {}; this.files = {}; this.revealed = false; }
}

export type CredentialRequestDrafts = Map<string, CredentialRequestDraft>;
export const CREDENTIAL_REQUEST_DRAFTS = Symbol('credential-request-drafts');
export const CREDENTIAL_REQUEST_READ_ONLY = Symbol('credential-request-read-only');

/** What a save keeps of a typed key, said without the key: its length, and what the save
 *  removes. The server applies the same rule (`pasted_secret` and the request's field save),
 *  so the note tells the person in advance what is saved. */
export function pastedKeyNote(value: string, bearer: boolean): { text: string; removes: boolean } | null {
  if (!value) return null;
  const trimmed = value.trim();
  const saved = bearer ? trimmed.replace(/^bearer\s+/i, '') : trimmed;
  const removed = [
    ...(trimmed !== value ? ['spaces at the ends'] : []),
    ...(saved !== trimmed ? ['the "Bearer " prefix'] : [])
  ];
  const count = Array.from(saved).length;
  const length = `${count} ${count === 1 ? 'character' : 'characters'}`;
  return removed.length
    ? { text: `${length} · Removes ${removed.join(' and ')}`, removes: true }
    : { text: length, removes: false };
}
