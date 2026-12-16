import type { ReadSql } from '../core/database/contracts.ts';
import { AUTOMATIC_COMPACTION_PROMPT } from '../conversation/runtime/configuration.ts';
import { calendar_date, invalid } from '../measures/logic/dates.ts';
import { activity_roles, MAINTENANCE, PROMPT_START } from './activity_sql.ts';
import { WORK_ACTIVITY_MAX_DAYS } from './configuration.ts';
import type { WorkActivityCounts, WorkActivityDay, WorkActivityJob } from './contracts.ts';

const DAY = 86400;

export function work_activity_window(first: unknown, last: unknown, now: number) {
  const start = calendar_date(first).getTime() / 1000;
  const end = calendar_date(last).getTime() / 1000 + DAY;
  if (end <= start || end - start > WORK_ACTIVITY_MAX_DAYS * DAY || end - DAY > now)
    throw invalid(`Choose 1 to ${WORK_ACTIVITY_MAX_DAYS} UTC days through today`);
  return { start, end, now };
}

// SQLite otherwise prefers the recipient index and reads prompts from every date.
// Resolve each conversation once, even when it has starts on several days.
const COUNTS = `
  WITH starts AS MATERIALIZED (
    SELECT e.conversation_id, CAST(e.created_at / ${DAY} AS INTEGER) AS day, count(*) AS runs
    FROM conversation_events e INDEXED BY work_turn_dates
    WHERE e.kind IN ('prompt','agent_turn_started')
      AND e.created_at>=? AND e.created_at<? AND e.created_at<=?
      AND (e.kind='agent_turn_started' OR (${PROMPT_START} AND NOT (${MAINTENANCE})))
    GROUP BY day, e.conversation_id
  ), ${activity_roles('starts')}
  SELECT s.day, c.project_id, count(DISTINCT c.worker) AS tickets_worked_on, sum(s.runs) AS agent_runs
  FROM starts s JOIN tracked c USING(conversation_id)
  GROUP BY s.day, c.project_id`;

export function read_work_activity(
  sql: ReadSql,
  { start, end, now }: Omit<WorkActivityJob, 'path'>,
) {
  const rows = sql.all<WorkActivityCounts & { day: number; project_id: string | null }>(COUNTS, [
    start,
    end,
    now,
    AUTOMATIC_COMPACTION_PROMPT,
    now,
  ]);
  const counts = new Map<number, Map<string | null, WorkActivityCounts>>();
  for (const { day, project_id, tickets_worked_on, agent_runs } of rows) {
    if (!counts.has(day)) counts.set(day, new Map());
    counts.get(day)!.set(project_id, { tickets_worked_on, agent_runs });
  }
  const projects = sql.all<{ project_id: string | null; project: string }>(
    'SELECT id AS project_id, name AS project FROM projects ORDER BY name',
  );
  projects.push({ project_id: null, project: 'No project' });
  const history = sql.get<{ earliest: number | null; expired: number | null }>(
    `
    SELECT (SELECT created_at FROM conversation_events INDEXED BY work_turn_dates
            WHERE kind IN ('prompt','agent_turn_started') AND created_at<=?
            ORDER BY created_at LIMIT 1) AS earliest,
           (SELECT max(cutoff_unix) FROM conversation_expired_ranges) AS expired`,
    [now],
  )!;
  const known_from = Math.max(history.earliest ?? Infinity, history.expired ?? -Infinity);
  const days: WorkActivityDay[] = [];
  for (let at = start; at < end; at += DAY) {
    const daily = counts.get(at / DAY);
    const unavailable = !daily && at + DAY <= known_from;
    const limitations: string[] = [];
    if (at < known_from)
      limitations.push('Retained conversation history does not cover the whole day.');
    if (at + DAY > now) limitations.push('This UTC day is still open.');
    days.push({
      date: new Date(at * 1000).toISOString().slice(0, 10),
      query_start_at: at,
      query_end_at: Math.min(at + DAY, now),
      limitation: limitations.join(' ') || null,
      unavailable_reason: unavailable ? 'No retained activity history covers this day.' : null,
      projects: unavailable
        ? []
        : projects.map((project) => ({
            ...project,
            ...(daily?.get(project.project_id) ?? { tickets_worked_on: 0, agent_runs: 0 }),
          })),
    });
  }
  return { days };
}
