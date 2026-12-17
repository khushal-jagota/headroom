import { CHIEF, OWNER } from '../contracts.ts';
import type { Principal } from '../contracts.ts';
import { is_record } from '../records.ts';

/** A Ticket and its contents have different parents. Its Worker owns the latter. */
export type Target =
  | { kind: 'panels' | 'manager' | 'chief' | 'ticket'; id: string }
  | { kind: 'work'; owner: Principal }
  | { kind: 'author'; author: Principal };

export const panels: Target = { kind: 'panels', id: 'panels' };
export type Supervisor = (ticketId: string) => string | null;

function scopeOf(actor: Principal) {
  return {
    everything: actor.kind === 'owner' || actor.kind === 'chief',
    manager: actor.kind === 'manager' ? actor.id : null,
    ticket: actor.kind === 'ticket' ? actor.id : null,
  };
}

/** One rule for every target. Authorship identifies who is speaking, even for the owner. */
export function standsAbove(actor: Principal, target: Target, supervisor: Supervisor): boolean {
  if (target.kind === 'author') return sameAuthor(actor, target.author);
  const scope = scopeOf(actor);
  if (scope.everything) return true;
  const subject = target.kind === 'work' ? target.owner : target;
  if (
    target.kind === 'work' &&
    ((subject.kind === 'manager' && subject.id === scope.manager) ||
      (subject.kind === 'ticket' && subject.id === scope.ticket))
  )
    return true;
  return (
    scope.manager !== null && subject.kind === 'ticket' && supervisor(subject.id) === scope.manager
  );
}

export function sameAuthor(actor: Principal, author: Principal): boolean {
  return actor.kind === author.kind && actor.id === author.id;
}
export function ownerReceipt(sender: Principal | null | undefined): boolean {
  return !!sender && sameAuthor(sender, OWNER);
}
export function defaultSupervisor(actor: Principal, supervisor: Supervisor): Principal {
  if (actor.kind === 'manager') return actor;
  const id = actor.kind === 'ticket' ? supervisor(actor.id) : null;
  return id === null ? CHIEF : { kind: 'manager', id };
}
export function manualManager(actor: Principal): string | null {
  return scopeOf(actor).manager;
}
export function searchScope(actor: Principal) {
  const { everything, manager, ticket } = scopeOf(actor);
  return { chief: everything, managers: everything || manager !== null, manager, ticket };
}
export function owned(owner: Principal): Target {
  return { kind: 'work', owner };
}
export function proposalTarget(id: string): Target {
  return { kind: 'author', author: { kind: 'ticket', id } };
}
export function workTarget(raw: unknown): Target {
  if (
    is_record(raw) &&
    (raw.kind === 'ticket' || raw.kind === 'manager') &&
    typeof raw.id === 'string'
  )
    return { kind: raw.kind, id: raw.id };
  if (is_record(raw) && raw.kind === 'chief') return { kind: 'chief', id: 'chief' };
  return panels;
}

export interface TargetFacts {
  supervisor: Supervisor;
  conversation(id: string): Target;
  upload(id: string): { destination: unknown; uploader: Principal } | undefined;
  credentialRequest(id: string): Target;
  source(id: string): Principal;
  output(kind: 'measures' | 'datasets', id: string): Principal | null;
  responsible(raw: unknown): Principal;
}

/** Resolve the affected record, never the role allowed to perform the operation.
 * null means a public read or a request made in the caller's own name.
 * A write without a narrower target acts on Panels. */
export function commandTarget(
  method: string,
  route: string,
  params: Record<string, string>,
  body: Record<string, unknown>,
  facts: TargetFacts,
  actor: Principal,
): Target | Target[] | null {
  const [family, section, action] = route.replace(/^\/(api\/)?/, '').split('/');
  const read = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const fallback = read ? null : panels;
  const ticket = (id: string): Target => ({ kind: 'ticket', id });
  if (route.endsWith('/send') && body.owner_read_through_sequence != null) return panels;
  if (family === 'tickets') {
    const id = params.ticket_id;
    if (read) return route.includes('/decision-operations/') ? ticket(id) : null;
    if (!id) {
      // A Worker submits its own Brief. The creation writer checks the assignment and ceiling.
      if (actor.kind === 'ticket' && method === 'POST' && !section) return owned(actor);
      const parent = workTarget(
        'manager' in body ? body.manager : defaultSupervisor(actor, facts.supervisor),
      );
      return parent.kind === 'manager' ? owned({ kind: 'manager', id: parent.id }) : panels;
    }
    if (route.endsWith('/propose')) return proposalTarget(id);
    if (method === 'PATCH' && !action && Object.keys(body).every((key) => key === 'recap'))
      return owned({ kind: 'ticket', id });
    return ticket(id);
  }
  if (family === 'collections')
    return ticket(params.collection === 'blockers' ? params.container_id : params.member_id);
  if (
    family === 'chief' ||
    (family === 'workers' && section === 'chief-of-staff' && action !== 'skill')
  )
    return read ? null : { kind: 'chief', id: 'chief' };
  if (family === 'managers') {
    const id = params.item_id;
    if (!id) return section === 'launch-defaults' ? panels : fallback;
    const record = owned({ kind: 'manager', id });
    if (
      read ||
      route.endsWith('/page') ||
      (method === 'PATCH' &&
        !action &&
        Object.keys(body).every((k) => k === 'goal' || k === 'recap'))
    )
      return record;
    return { kind: 'manager', id };
  }
  if (family === 'files' || family === 'conversation-history' || family === 'artifact-catalog') {
    const id = params.manager_id ?? (params.kind === 'manager' ? params.owner_id : undefined);
    return id ? owned({ kind: 'manager', id }) : fallback;
  }
  if (family === 'work-moves') {
    // The operation feed is scoped item by item, including resource snapshots.
    if (read && section === 'operations') return null;
    return read || section === 'everything' ? panels : workTarget(body.owner);
  }
  if (family === 'recap-requests') return workTarget(body.target);
  if (family === 'messages' || family === 'message-attachments') return null;
  if (family === 'credentials' && section === 'requests') {
    if (read || !params.request_id) return null;
    return route.endsWith('/save') ? panels : facts.credentialRequest(params.request_id);
  }
  if (family === 'conversation') {
    if (section === 'search') return owned(actor);
    if (route.endsWith('/sign-in')) return panels;
    if (section === 'video-uploads') {
      const upload = params.upload_id ? facts.upload(params.upload_id) : undefined;
      const dest = params.upload_id ? upload?.destination : body.destination;
      const target =
        is_record(dest) && dest.kind === 'conversation' && typeof dest.id === 'string'
          ? facts.conversation(dest.id)
          : workTarget(dest);
      return upload ? [target, { kind: 'author', author: upload.uploader }] : target;
    }
    if (section === 'owner-sends' || route.endsWith('/owner-read')) return panels;
    if (
      params.conversation_id &&
      (!read || route.endsWith('/cancellations') || route.includes('/answer-receipts/'))
    )
      return facts.conversation(params.conversation_id);
    if (route.endsWith('/backends') && typeof body.ticket_id === 'string')
      return owned({ kind: 'ticket', id: body.ticket_id });
    if (section === 'voice-transcriptions') return null;
  }
  if (family === 'measure-sources' && !read) {
    if (!params.source_id) return owned(facts.responsible(body.responsible));
    const current = owned(facts.source(params.source_id));
    return action === 'responsible'
      ? [current, owned(facts.responsible(body.responsible))]
      : current;
  }
  if ((family === 'measures' || family === 'datasets') && !read) {
    const id = params.measure_id ?? params.dataset_id;
    if (id) {
      const owner = facts.output(family, id);
      return owner ? owned(owner) : panels;
    }
    if (family === 'measures' && body.origin === 'manual') {
      const manager = manualManager(actor);
      return manager ? owned({ kind: 'manager', id: manager }) : panels;
    }
    return typeof body.source_id === 'string' ? owned(facts.source(body.source_id)) : panels;
  }
  if (
    family === 'previews' ||
    family === 'updates' ||
    (family === 'server-move' && !section) ||
    // Device data includes APNs Live Activity history, even on a GET.
    (family === 'notifications' && (section === 'desktop' || section === 'apns'))
  )
    return panels;
  return fallback;
}
