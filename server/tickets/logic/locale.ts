/**
 * The `locale` the API answers for a Ticket. Storage and server code say `external`, but the
 * installed iPhone builds 16 and 17 know only `macos` for a Ticket on an external machine.
 * Until the iPhone floor passes build 17, the API keeps answering `macos`.
 */
export function ticket_locale_answer(locale: string): string {
  return locale === 'external' ? 'macos' : locale;
}
