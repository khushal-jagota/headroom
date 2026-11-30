import type { FastifyRequest } from 'fastify';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import { listProjects } from './data/index.ts';

export class ProjectListResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (key !== '/api/projects?detail=full') return null;
    return content_snapshot({ projects: listProjects(sql) });
  }
}
