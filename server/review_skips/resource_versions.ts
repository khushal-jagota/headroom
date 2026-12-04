import type { FastifyRequest } from 'fastify';
import type { ReadSql } from '../core/database/contracts.ts';
import { read_review_queue } from '../navigation/views/review_cards.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import { read_review_skips } from './data.ts';

export class ReviewSkipResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (key === '/api/review/queue') return content_snapshot(read_review_queue(sql));
    if (key === '/api/review-skips') return content_snapshot({ entries: read_review_skips(sql) });
    return null;
  }
}
