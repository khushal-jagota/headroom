import type { FastifyRequest } from 'fastify';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { TicketChange } from './core/apply.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import { worker_workspace } from '../runtime/conversation_start.ts';
import { ticket_run_choice } from './data/index.ts';
import type { EmployeeLaunchConfiguration } from './contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { TICKET_PROJECT_ID } from './data/project.ts';
import { field_revision, workspace_field, workspace_ticket } from './workspace/views.ts';
import * as step_attempts from './data/step_attempts.ts';

/** Only these saved choices and the home workspace enter the worker's start values.
 * A version check needs neither the Ticket fields nor the role and skill text. */
export function ticket_start_values(sql: ReadSql, database: Database, ticket_id: string) {
  const ticket = sql.get<EmployeeLaunchConfiguration & { id: string }>(
    'SELECT id,employee_backend,employee_launch_model,employee_launch_reasoning_effort FROM tickets WHERE id=?',
    [ticket_id],
  );
  if (!ticket) throw new PlannerError('not_found', 'ticket not found', { ticket_id });
  const [folder, workspace_path_policy] = worker_workspace(database);
  return {
    ...ticket_run_choice(ticket),
    workspace_folder: workspace_path_policy === 'executor_default' ? null : folder,
    workspace_path_policy,
  };
}

export function ticket_start_resources(database: Database): ResourceProvider {
  return {
    capture(sql, _request, key) {
      const match = /^\/api\/tickets\/([^/?]+)\/conversation\/start-values$/.exec(key);
      if (!match) return null;
      const body = ticket_start_values(sql, database, decodeURIComponent(match[1]));
      return content_snapshot(body);
    },
  };
}

export class TicketWorkspaceResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    const match = /^\/api\/tickets\/([^/?]+)\/workspace(?:\/fields\/([^/?]+))?$/.exec(key);
    if (!match) return null;
    const ticket_id = decodeURIComponent(match[1]);
    if (match[2] !== undefined) {
      const field = decodeURIComponent(match[2]),
        revision = field_revision(sql, ticket_id, field);
      return { revision, read: () => workspace_field(sql, ticket_id, field) };
    }
    const row = sql.get<{ manager_id: string | null; project_id: string | null }>(
      `SELECT t.manager_id, ${TICKET_PROJECT_ID} AS project_id
       FROM tickets t LEFT JOIN managers m ON m.id=t.manager_id WHERE t.id=?`,
      [ticket_id],
    );
    if (!row) throw new PlannerError('not_found', 'ticket not found', { ticket_id });
    const dependencies: [string, string][] = [['ticket', ticket_id]];
    if (row.manager_id !== null) dependencies.push(['manager', row.manager_id]);
    if (row.project_id !== null) dependencies.push(['project', row.project_id]);
    dependencies.push(
      ...sql
        .all<{ blocking_ticket_id: string }>(
          'SELECT blocking_ticket_id FROM ticket_blocks WHERE blocked_ticket_id=? ORDER BY blocking_ticket_id',
          [ticket_id],
        )
        .map((r) => ['ticket', r.blocking_ticket_id] as [string, string]),
    );
    const revision = JSON.stringify([
      dependencies.map(([kind, id]) => [
        kind,
        id,
        String(
          sql.get<{ revision: number }>(
            'SELECT revision FROM resource_source_versions WHERE source_kind=? AND source_id=?',
            ['workspace-' + kind, id],
          )?.revision ?? 0,
        ),
      ]),
      step_attempts.unresolved_notes(sql, ticket_id).map((row) => [row.decision_id, row.status]),
    ]);
    return { revision, read: () => workspace_ticket(sql, ticket_id) };
  }
}

/**
 * The `apply()` observer that moves the revision an open Ticket workspace reads, for every Ticket
 * a write changed. A new or removed blocker changes the blocked Ticket, so its revision moves too.
 */
export function observe_ticket_resource_versions(tx: TransactionSql, change: TicketChange): void {
  for (const { ticket_id } of change.tickets)
    tx.run(
      "INSERT INTO resource_source_versions(source_kind,source_id,revision) VALUES ('workspace-ticket',?,1) ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1",
      [ticket_id],
    );
}
