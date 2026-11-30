import type { FastifyRequest } from 'fastify';
import { requestContext, requireOwner } from '../core/authority/identity.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import { read_operations } from './operations.ts';

export class WorkMoveOperationResources implements ResourceProvider {
  capture(sql: ReadSql, request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (key !== '/api/work-moves/operations') return null;
    requireOwner(requestContext(request, sql));
    return content_snapshot({ operations: read_operations(sql) });
  }
}
