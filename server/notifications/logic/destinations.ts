// The same destinations build push links and tell the browser which ones to accept.
export const NOTIFICATION_DESTINATIONS = {
  exact: { home: '/#/', chief: '/#/agents/chief-of-staff' },
  // Stored notifications can still carry the old Ticket link.
  prefixes: { workspace: '/#/workspace/', legacy_ticket: '/#/ticket/' },
} as const;

export function ticket_destination(id: string): string {
  return NOTIFICATION_DESTINATIONS.prefixes.workspace + id;
}
