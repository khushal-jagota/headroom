import { admitCommand } from '../core/authority/intake.ts';
import { requestContext } from '../core/authority/identity.ts';
/** Manager documents and the Chief page share the selected-resource protocol. */
import type { FastifyRequest } from 'fastify';
import type { Clock } from '../core/clock.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { manager_workspace_document } from './views.ts';
import { chosen_agent_machine_id } from '../machines/conversation_machine.ts';
import { read_page, page_readings_snapshot } from './pages.ts';
import { calendar_now } from '../pages/calendar.ts';
import { TestClock } from '../core/clock.ts';
import { current_manager_id } from './id_replacements.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import { read_avatars } from './avatars.ts';
let clock: Clock;
export function configure_manager_resources(value: Clock): void {
  clock = value;
}
function revision(sql: ReadSql, kind: string, id: string): string {
  return String(
    sql.get<{ revision: number }>(
      'SELECT revision FROM resource_source_versions WHERE source_kind=? AND source_id=?',
      [kind, id],
    )?.revision ?? 0,
  );
}
export class ManagerDocumentResources implements ResourceProvider {
  capture(sql: ReadSql, request: FastifyRequest, key: string): ResourceSnapshot | null {
    const manager = (encoded: string) => {
      const item_id = current_manager_id(sql, decodeURIComponent(encoded));
      admitCommand(sql, requestContext(request, sql).principal, 'GET', key, { item_id }, {});
      return item_id;
    };
    if (key === '/api/chief/page') {
      const row = sql.get<{ page_revision: number }>(
        'SELECT page_revision FROM chief_page WHERE singleton=1',
      );
      if (!row) throw new Error('Chief page singleton is missing');
      return { revision: String(row.page_revision), read: () => read_page(sql, null) };
    }
    // A read in parts names its part, and the ranges its viewer chose.
    const readings = /^\/api\/(?:chief|managers\/([^/?]+))\/page\/readings(?:\?(.*))?$/.exec(key),
      query = new URLSearchParams(readings?.[2] ?? '');
    if (
      readings &&
      [...query.keys()].every((name) => ['part', 'ranges', 'chart_ranges'].includes(name))
    )
      return page_readings_snapshot(
        sql,
        readings[1] === undefined ? null : manager(readings[1]),
        calendar_now(clock),
        clock instanceof TestClock ? clock.isoformat() : undefined,
        request.server.server,
        {
          part: query.get('part') ?? undefined,
          ranges: query.get('ranges') ?? undefined,
          chart_ranges: query.get('chart_ranges') ?? undefined,
        },
      );
    const match = /^\/api\/managers\/([^/?]+)\/workspace-content$/.exec(key);
    if (!match) return null;
    const id = manager(match[1]);
    return {
      // A move changes the Manager's machine without a write to the Manager row.
      revision:
        revision(sql, 'workspace-manager', id) +
        ':' +
        chosen_agent_machine_id(sql, `manager_${id}`),
      read: () => manager_workspace_document(sql, id),
    };
  }
}
/** Every avatar, so a screen that shows any of them refreshes when one changes. */
export class AvatarResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (key !== '/api/avatars') return null;
    return content_snapshot(read_avatars(sql));
  }
}
