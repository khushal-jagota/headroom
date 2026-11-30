import { PlannerError } from '../../core/contracts.ts';
import type { LegacyTicketLocale } from '../contracts.ts';
/** A request's legacy `locale` alias. Older clients and machines still send it. */
export function require_ticket_locale(raw: unknown): LegacyTicketLocale {
  if (raw === 'vps' || raw === 'macos') return raw;
  throw new PlannerError('validation', 'locale must be vps or macos', {
    locale: String(raw),
  });
}
