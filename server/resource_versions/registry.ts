import { AvatarResources, ManagerDocumentResources } from '../managers/resource_versions.ts';
import { MeasureResources } from '../measures/resource_versions.ts';
import { HeadlineResources } from '../pages/resource_versions.ts';
import { ChiefResources } from '../worker_settings/resource_versions.ts';
import type { FastifyRequest } from 'fastify';
import { TicketListResources, TicketWorkspaceResources } from '../tickets/resource_versions.ts';
import { WorkerTypeResources } from '../worker_types/resource_versions.ts';
import { WorkMoveOperationResources } from '../work_moves/resource_versions.ts';
import { ProjectListResources } from '../projects/resource_versions.ts';
import { ReviewSkipResources } from '../review_skips/resource_versions.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from './contracts.ts';
/** Later domains add providers at the composition point, without changes to these routes. */
export const providers: readonly ResourceProvider[] = [
  new MeasureResources(),
  new HeadlineResources(),
  new WorkerTypeResources(),
  new TicketWorkspaceResources(),
  new ChiefResources(),
  new ManagerDocumentResources(),
  new WorkMoveOperationResources(),
  new ProjectListResources(),
  new AvatarResources(),
  new ReviewSkipResources(),
  new TicketListResources(),
];
export function capture(
  providers: readonly ResourceProvider[],
  sql: ReadSql,
  request: FastifyRequest,
  key: string,
): ResourceSnapshot | null {
  for (const provider of providers) {
    const snapshot = provider.capture(sql, request, key);
    if (snapshot !== null) return snapshot;
  }
  return null;
}
