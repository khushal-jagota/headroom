import type { FastifyRequest } from 'fastify';
import type { Clock } from '../core/clock.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { calendar_now } from './calendar.ts';
import { headlines_json, headlines_revision } from './headlines.ts';
let clock: Clock;
export function configure_headline_resources(value: Clock): void {
  clock = value;
}
export class HeadlineResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (key !== '/api/headlines') return null;
    const now = calendar_now(clock);
    return { revision: headlines_revision(sql, now), read: () => headlines_json(sql, now) };
  }
}
