import type { Machine } from "./machines/contracts";
import type { ConversationSignal } from "./conversationSignal";
import type { TicketGroup } from "../../../server/tickets/logic/status_presentation";

/**
 * The API's `locale` for a Ticket on an external machine. The server stores `external`, but
 * the API answers `macos` while installed iPhone builds 16 and 17 read that value.
 */
export const EXTERNAL_LOCALE = "macos";
export type TicketLocale = "vps" | typeof EXTERNAL_LOCALE;
export type ExecutorIdentity = {
  protocol_version: number;
  application_revision: string;
  spool_format_version: number;
  executor_incarnation: string;
};
export type ExecutorRefusal = {
  /** Completes a sentence that starts with the machine's name, such as "needs an update". */
  reason: string;
  // A machine on the old WebSocket transport is refused before it can name itself.
  peer_identity: ExecutorIdentity | null;
  server_identity: ExecutorIdentity;
  refused_at_ms: number;
};
// What the server last heard from the machine's lease. `since_ms` is when that began:
// continuous presence, the going-to-sleep lease, the last lease, or the refusal.
export type MachinePresence = "present" | "asleep" | "not_heard_from" | "never" | "refused";
export type WorkerCleanupUncertainty = { ticket_id: string; conversation_id: string; reason: string };
export type MachineStatus = {
  cleanup_uncertainties?: WorkerCleanupUncertainty[];
  legacy_cleanup_notice?: string | null;
  presence?: MachinePresence;
  since_ms?: number | null;
  identity?: ExecutorIdentity | null;
  last_contact_at_ms: number | null;
  refusal?: ExecutorRefusal | null;
  update?: {
    request_id: string;
    target_revision: string;
    phase: "waiting" | "downloading" | "ready_to_restart" | "current" | "failed" | "reverted" | "unavailable";
    detail: string | null;
  } | null;
};
export type ExecutorHealth = MachineStatus & {
  mode: "local" | "remote";
};
export function machineName(locale?: TicketLocale, machineId?: string | null, machines?: readonly Machine[]): string {
  const stored = machineId ? machines?.find(machine => machine.machine_id === machineId)?.name : undefined;
  return stored || (locale === EXTERNAL_LOCALE ? "Remote machine" : locale === "vps" ? "Home" : "Machine");
}
export function unknownActivityText(name?: string): string {
  return name ? `Current activity on ${name} is unknown.` : "Current activity is unknown.";
}
export function machineActivityKnown(health: ExecutorHealth | undefined): boolean {
  return health?.mode === "remote" && health.presence === "present";
}
export function measuredContact(health: MachineStatus | undefined): string {
  if (health?.last_contact_at_ms == null) return "Last contact: unknown.";
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `Last contact: ${new Intl.DateTimeFormat(undefined, {dateStyle:"medium",timeStyle:"medium",timeZone:timezone}).format(health.last_contact_at_ms)} · ${timezone}.`;
}

// "14:02" today, "7 Nov, 14:02" on another day, in the viewer's time zone unless one is given.
function machineClockTime(at: number, now: number, timeZone?: string): string {
  const day = (time: number) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(time);
  const time = { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone } as const;
  return new Intl.DateTimeFormat("en-GB", day(at) === day(now) ? time : { day: "numeric", month: "short", ...time }).format(at);
}

// Describe known absence. Presence and unknown health have no label.
export function machinePresenceLabel(health: MachineStatus | undefined, now: number = Date.now(), timeZone?: string, name = "The machine"): string | null {
  const since = health?.since_ms == null ? "" : ` since ${machineClockTime(health.since_ms, now, timeZone)}`;
  switch (health?.presence) {
    case "asleep": return `Asleep${since}`;
    case "not_heard_from": return `Not heard from${since}`;
    case "never": return `${name} has not connected yet.`;
    case "refused": return health.refusal ? `${name} ${health.refusal.reason}` : null;
    default: return null;
  }
}

/** Whether a worker holds the Ticket: the server places it in the agent group. */
export type AgentHoldFacts = { group?: TicketGroup };
export type MachineTicketFacts = AgentHoldFacts & {
  locale?: TicketLocale;
  conversation_signal?: Partial<ConversationSignal> | null;
};
// The legacy locale marks Tickets that wait for a remote machine.
export function machineTicketActivityLabel(health: MachineStatus | undefined, ticket: MachineTicketFacts, name = "the machine"): string | null {
  if (ticket.locale !== EXTERNAL_LOCALE) return null;
  const presence = health?.presence;
  if (presence === "refused") return health?.refusal ? `${name} ${health.refusal.reason}` : null;
  if (presence !== "asleep" && presence !== "not_heard_from" && presence !== "never") return null;
  if (ticket.conversation_signal?.working) return `Paused: ${name} is away`;
  return ticket.group === "agent" ? `Waiting for ${name}` : null;
}
export function machineVersionDescription(identity: ExecutorIdentity): string {
  return `${identity.application_revision.slice(0, 12)} · protocol ${identity.protocol_version} · outbox ${identity.spool_format_version}`;
}
