import { PlannerError } from '../../core/contracts.ts';
import type { LegacyTicketLocale } from '../contracts.ts';
/** A request's legacy `locale` alias. Older clients and machines still send it. */
export function require_ticket_locale(raw: unknown): LegacyTicketLocale {
  if (raw === 'vps' || raw === 'macos') return raw;
  throw new PlannerError('validation', 'locale must be vps or macos', {
    locale: String(raw),
  });
}
/**
 * The `locale` the API answers for a Ticket. Storage and server code say `external`, but the
 * installed iPhone builds 16 and 17 know only `macos` for a Ticket on an external machine.
 * Until the iPhone floor passes build 17, the API keeps answering `macos`.
 */
export function ticket_locale_answer(locale: string): string {
  return locale === 'external' ? 'macos' : locale;
}
