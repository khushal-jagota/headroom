import { canonical_principal } from '../../agent_identity/data.ts';
import { is_body_read } from '../http/body_reads.ts';
import { is_record } from '../records.ts';
import type { FastifyRequest } from 'fastify';
import { PlannerError } from '../contracts.ts';
import type { Principal } from '../contracts.ts';
import { requestContext } from './identity.ts';
import { requireAbove, supervisor } from './service.ts';
import { commandTarget, workTarget, type TargetFacts } from './logic.ts';
import type { AuthoritySql } from './service.ts';
import { current_manager_id } from '../../managers/id_replacements.ts';
function object(value: unknown): Record<string, unknown> {
  return is_record(value) ? value : {};
}
export function principal(raw: unknown): Principal {
  if (!is_record(raw)) throw new PlannerError('validation', 'target must be a principal object');
  const value = object(raw),
    kind = value.kind;
  if (typeof kind !== 'string' || !['owner', 'chief', 'manager', 'ticket'].includes(kind))
    throw new PlannerError(
      'validation',
      'recipient kind must be owner, chief, manager, or ticket',
      { kind: kind ?? null },
    );
  if (typeof value.id !== 'string' || !value.id.trim())
    throw new PlannerError('validation', `${kind} recipient id is required`, {
      id: value.id ?? null,
    });
  const id = value.id.trim();
  if ((kind === 'owner' || kind === 'chief') && id !== kind)
    throw new PlannerError('validation', `${kind} principal id must be ${kind}`, { id: value.id });
  return { kind, id } as Principal;
}
export interface AdmissionDependencies {
  /** Supplied by the measure area when it registers its routes. */
  sourceResponsible?: (sql: AuthoritySql, sourceId: string) => Principal;
  outputOwner?: (sql: AuthoritySql, kind: 'measures' | 'datasets', id: string) => Principal | null;
  parseSourceResponsible?: (value: unknown) => Principal;
}
function required<T>(value: T | undefined, name: string): T {
  if (!value) throw new Error(`Authority dependency ${name} is not composed`);
  return value;
}
/** A message does not act on its recipient, so any identified caller may message anyone. */
export function admitMessage(caller: Principal, recipient: Principal): void {
  if (
    recipient.kind === 'unidentified' ||
    (caller.kind === 'unidentified' && unidentifiedCommandRefusal({ target: recipient }))
  )
    throw new PlannerError('validation', 'unsupported message principal kind');
}
function facts(sql: AuthoritySql, deps: AdmissionDependencies): TargetFacts {
  return {
    supervisor: (id) => supervisor(sql, id),
    conversation(id) {
      const current = canonical_principal(sql, id);
      if (current) return workTarget(current);
      const ticket = sql.get<{ id: string }>(
        'SELECT ticket_id AS id FROM ticket_conversations WHERE conversation_id=?',
        [id],
      );
      return workTarget(ticket && { kind: 'ticket', id: ticket.id });
    },
    upload(id) {
      const row = sql.get<{ destination_json: string; uploader: string }>(
        'SELECT destination_json,uploader FROM conversation_video_uploads WHERE upload_id=?',
        [id],
      );
      return (
        row && { destination: JSON.parse(row.destination_json), uploader: JSON.parse(row.uploader) }
      );
    },
    credentialRequest(id) {
      return workTarget(
        sql.get(
          'SELECT requester_kind AS kind, requester_id AS id FROM credential_requests WHERE request_id=?',
          [id],
        ),
      );
    },
    source: (id) => required(deps.sourceResponsible, 'sourceResponsible')(sql, id),
    output: (kind, id) => required(deps.outputOwner, 'outputOwner')(sql, kind, id),
    responsible: (raw) => required(deps.parseSourceResponsible, 'parseSourceResponsible')(raw),
  };
}
export function admitCommand(
  sql: AuthoritySql,
  caller: Principal,
  method: string,
  route: string,
  params: Record<string, string>,
  body: Record<string, unknown>,
  deps: AdmissionDependencies = {},
): void {
  if (is_body_read(method, route)) return;
  if (route === '/api/messages/send' && method === 'POST')
    admitMessage(caller, principal(body.target));
  const target = commandTarget(method, route, params, body, facts(sql, deps), caller);
  if (target)
    for (const item of Array.isArray(target) ? target : [target]) requireAbove(sql, caller, item);
}
export function unidentifiedWriteRefusal(
  request: FastifyRequest,
  sql?: AuthoritySql,
): PlannerError | null {
  const route = request.url.split('?')[0]!;
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || is_body_read(request.method, route))
    return null;
  let caller: Principal;
  try {
    caller = requestContext(request, sql).principal;
  } catch (error) {
    if (error instanceof PlannerError) return error;
    throw error;
  }
  if (caller.kind !== 'unidentified') return null;
  const media = (request.headers['content-type'] ?? '').split(';')[0]!.toLowerCase();
  const json = !media || media === 'application/json' || /^application\/.+\+json$/.test(media);
  return unidentifiedCommandRefusal(route === '/api/messages/send' && json ? request.body : null);
}
/**
 * The one write that a caller without a Panels identity may make is a message to the Chief.
 * `message_body` is the body of a message send, and null for any other write.
 */
export function unidentifiedCommandRefusal(message_body: unknown): PlannerError | null {
  if (object(object(message_body).target).kind === 'chief') return null;
  return new PlannerError(
    'agent_forbidden',
    'this request has no Panels identity, so it can only read and send a message to the Chief. For a direct API operation, use `panels api METHOD PATH --input-json -`; the CLI sends the conversation credential automatically. An agent without a launch credential resumes through its Panels conversation. The owner uses the Panels web app or the iOS app.',
  );
}
export function requestAdmission(
  sql: AuthoritySql,
  request: FastifyRequest,
  deps: AdmissionDependencies = {},
): void {
  const route = request.routeOptions.url ?? request.url.split('?')[0]!,
    params = object(request.params) as Record<string, string>;
  // Both admission and the handler use these same decoded route parameters.
  if (params.item_id !== undefined && route.startsWith('/api/managers/'))
    params.item_id = current_manager_id(sql, params.item_id);
  else if (params.manager_id !== undefined && route.startsWith('/files/'))
    params.manager_id = current_manager_id(sql, params.manager_id);
  else if (params.kind === 'manager' && params.owner_id !== undefined)
    params.owner_id = current_manager_id(sql, params.owner_id);
  const unidentified = unidentifiedWriteRefusal(request, sql);
  if (unidentified) throw unidentified;
  const caller = requestContext(request, sql).principal;
  const media = (request.headers['content-type'] ?? '').split(';')[0]!.toLowerCase();
  const body =
    (!media || media === 'application/json' || /^application\/.+\+json$/.test(media)) &&
    !route.startsWith('/files/')
      ? object(request.body)
      : {};
  admitCommand(sql, caller, request.method, route, params, body, deps);
}
