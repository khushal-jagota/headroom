/** Read only aggregate work facts from the home that admitted the source run. */
import type { ReadSql } from '../core/database/contracts.ts';
import { TICKET_PROJECT_ID } from '../tickets/data/project.ts';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import { default_instance_id_for_driver } from '../drivers/core/identity.ts';
import { AUTOMATIC_COMPACTION_PROMPT } from '../conversation/runtime/configuration.ts';
import { is_json_record } from '../core/http/numeric_json.ts';
import {
  calendar_date,
  date_range,
  invalid,
  local_date,
  local_midnight,
  offset_date,
  timezone,
} from '../measures/logic/dates.ts';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MAX_QUERY_DAYS = 366;
const SUBAGENT_LIMITATION =
  'Subagent counts include observed direct launches. Nested and unrecorded launches are missing.';

type Period = { date: string; start: number; end: number };
type Agent = { agent: string; project_id: string | null };
type Turn = Agent & { start: number; end: number | null };
type Launch = Agent & { start: number };
type ActivityValues = {
  agent_hours: number;
  agents: number;
  agents_including_observed_subagents: number;
};

function periods_for(raw: unknown, now: number): Period[] {
  if (
    !is_json_record(raw) ||
    Object.keys(raw).some(
      (key) => !['first_date', 'last_date', 'timezone', 'period', 'week_start'].includes(key),
    ) ||
    typeof raw.first_date !== 'string' ||
    typeof raw.last_date !== 'string' ||
    typeof raw.timezone !== 'string' ||
    (raw.period !== 'day' && raw.period !== 'week')
  )
    throw invalid(
      'agent_activity requires first_date, last_date, timezone, and a day or week period',
    );
  const first = calendar_date(raw.first_date);
  const last = calendar_date(raw.last_date);
  const zone = timezone(raw.timezone);
  if (
    last < first ||
    last.getTime() - first.getTime() >= MAX_QUERY_DAYS * 86400000 ||
    raw.last_date > local_date(now, zone)
  )
    throw invalid('agent_activity dates must span at most 366 days through today');
  const weekly = raw.period === 'week';
  const weekday = typeof raw.week_start === 'string' ? WEEKDAYS.indexOf(raw.week_start) : -1;
  if (weekly ? weekday < 0 : raw.week_start !== undefined)
    throw invalid('agent_activity requires week_start as a weekday name only for weekly periods');
  return date_range(raw.first_date, raw.last_date)
    .filter((date) => !weekly || calendar_date(date).getUTCDay() === weekday)
    .map((date) => ({
      date,
      start: local_midnight(date, zone),
      end: local_midnight(offset_date(date, weekly ? 7 : 1), zone),
    }));
}

// Use role identity for retained past sessions. Canonical associations also cover legacy
// conversations that predate role markers, and project assignment comes from current records.
const ROLES = `
  WITH identities AS MATERIALIZED (
    SELECT c.conversation_id, c.backend_key, tc.ticket_id,
      (SELECT owner_id FROM conversation_history_catalog h
       WHERE h.conversation_id=c.conversation_id AND h.owner_kind='manager' LIMIT 1) AS history_manager,
      (SELECT json_extract(value,'$[1]') FROM json_each(c.identity_environment_variables)
       WHERE json_extract(value,'$[0]')='PLAN_ACTOR') AS role,
      (SELECT json_extract(value,'$[1]') FROM json_each(c.identity_environment_variables)
       WHERE json_extract(value,'$[0]')='PLAN_TICKET_ID') AS role_ticket,
      (SELECT agent_key FROM agents a WHERE a.conversation_id=c.conversation_id LIMIT 1) AS current_agent
    FROM conversations c LEFT JOIN ticket_conversations tc USING(conversation_id)
    WHERE c.created_at<=? AND c.latest_sequence>0
  ), ownership AS (
    SELECT *, coalesce(ticket_id, CASE WHEN role='worker' THEN role_ticket END) AS worker,
      coalesce(history_manager, CASE WHEN current_agent GLOB 'manager_*' THEN substr(current_agent,9) END) AS manager
    FROM identities
  ), tracked AS MATERIALIZED (
    SELECT c.conversation_id, c.backend_key,
      CASE WHEN worker IS NOT NULL THEN 'worker:'||worker
           WHEN manager IS NOT NULL THEN 'manager:'||manager ELSE 'chief' END AS agent,
      CASE WHEN worker IS NOT NULL THEN ${TICKET_PROJECT_ID} ELSE supervisor.project_id END AS project_id
    FROM ownership c
    LEFT JOIN tickets t ON t.id=c.worker
    LEFT JOIN managers m ON m.id=t.manager_id
    LEFT JOIN managers supervisor ON supervisor.id=c.manager
    WHERE worker IS NOT NULL OR manager IS NOT NULL OR role='chief' OR current_agent='chief_of_staff'
  )`;

// Extra prompts in one accepted batch are adjacent records with the same timestamp.
function read_turns(sql: ReadSql, now: number, first: number, end: number): Turn[] {
  return sql.all<Turn>(
    ROLES +
      `,
    boundaries AS (
      SELECT e.conversation_id, e.kind, e.created_at AS start,
        CASE WHEN e.kind='prompt' THEN
          coalesce(json_extract(e.payload,'$.system_generated'),0)=1
          AND coalesce(json_extract(e.payload,'$.text'),'')=?
          ELSE 0 END AS maintenance,
        lead(e.kind) OVER turns AS next_kind, lead(e.created_at) OVER turns AS next_at
      FROM tracked c JOIN conversation_events e USING(conversation_id)
      WHERE e.created_at<=? AND (e.kind IN ('agent_turn_started','turn_ended') OR
        (e.kind='prompt' AND coalesce(json_extract(e.payload,'$.mode'),'')<>'steer'
          AND NOT EXISTS (
            SELECT 1 FROM conversation_events p
            WHERE p.conversation_id=e.conversation_id AND p.sequence=e.sequence-1
              AND p.created_at=e.created_at AND p.kind='prompt'
              AND coalesce(json_extract(p.payload,'$.mode'),'')<>'steer'
          )))
      WINDOW turns AS (PARTITION BY e.conversation_id ORDER BY e.sequence)
    )
    SELECT c.agent,c.project_id,b.start,CASE WHEN b.next_kind='turn_ended' THEN b.next_at END AS end
    FROM boundaries b JOIN tracked c USING(conversation_id)
    WHERE b.kind<>'turn_ended' AND NOT b.maintenance AND b.start<?
      AND (b.start>=? OR (b.next_kind='turn_ended' AND b.next_at>?))
  `,
    [now, AUTOMATIC_COMPACTION_PROMPT, now, end, first, first],
  );
}

const launch_signals = JSON.stringify(
  BUILT_IN_DRIVERS.flatMap((driver) => {
    const signal = driver.recorded_subagent_launches;
    return signal === undefined
      ? []
      : [
          {
            backend_key: default_instance_id_for_driver(driver.driver_kind),
            ...signal,
          },
        ];
  }),
);

function read_launches(sql: ReadSql, now: number, first: number, end: number): Launch[] {
  return sql.all<Launch>(
    ROLES +
      `,
    signals AS MATERIALIZED (
      SELECT json_extract(value,'$.backend_key') AS backend_key,
        json_extract(value,'$.kind') AS kind, json_extract(value,'$.titles') AS titles,
        json_extract(value,'$.id_prefix') AS id_prefix
      FROM json_each(?)
    ), calls AS MATERIALIZED (
      SELECT e.conversation_id,e.sequence,e.created_at AS start,
        json_extract(e.payload,'$.tool_call_id') AS id
      FROM tracked c JOIN signals sig USING(backend_key)
        JOIN conversation_events e USING(conversation_id)
      WHERE e.kind='tool_call_started' AND e.created_at>=? AND e.created_at<? AND e.created_at<=?
        AND sig.kind='completed_tool'
        AND json_extract(e.payload,'$.title') IN (SELECT value FROM json_each(sig.titles))
    ), launches AS (
      SELECT e.conversation_id,min(e.created_at) AS start
      FROM tracked c JOIN signals sig USING(backend_key)
        JOIN conversation_events e USING(conversation_id)
      WHERE sig.kind='background_start' AND e.kind='background_task_started' AND e.created_at<=?
        AND substr(json_extract(e.payload,'$.task_id'),1,length(sig.id_prefix))=sig.id_prefix
        AND length(json_extract(e.payload,'$.task_id'))>length(sig.id_prefix)
      GROUP BY c.backend_key,json_extract(e.payload,'$.task_id')
      HAVING start>=? AND start<?
      UNION ALL
      SELECT s.conversation_id,min(s.start)
      FROM calls s
      WHERE s.id IS NOT NULL AND (
        SELECT json_extract(f.payload,'$.tool_call_status') FROM conversation_events f
        WHERE f.conversation_id=s.conversation_id AND f.sequence>s.sequence AND f.created_at<=?
          AND f.kind='tool_call_finished' AND json_extract(f.payload,'$.tool_call_id')=s.id
        ORDER BY f.sequence LIMIT 1
      )='completed'
      GROUP BY s.conversation_id,s.id
    )
    SELECT c.agent,c.project_id,l.start FROM launches l JOIN tracked c USING(conversation_id)
  `,
    [now, launch_signals, first, end, now, now, first, end, now],
  );
}

type Bucket = { intervals: Map<string, [number, number][]>; children: number };
function summarize(bucket: Bucket): ActivityValues {
  let seconds = 0;
  for (const intervals of bucket.intervals.values()) {
    let through = -Infinity;
    for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
      seconds += Math.max(0, end - Math.max(start, through));
      through = Math.max(end, through);
    }
  }
  return {
    agent_hours: seconds / 3600,
    agents: bucket.intervals.size,
    agents_including_observed_subagents: bucket.intervals.size + bucket.children,
  };
}

export function read_agent_activity(sql: ReadSql, raw: unknown, now: number) {
  const periods = periods_for(raw, now);
  if (!periods.length) return [];
  const first = periods[0]!.start;
  const end = periods.at(-1)!.end;
  const turns = read_turns(sql, now, first, end);
  const launches = read_launches(sql, now, first, end);
  const history = sql.get<{ earliest: number | null; expired: number | null }>(
    ROLES +
      `
    SELECT (SELECT min(e.created_at) FROM tracked c JOIN conversation_events e USING(conversation_id)
              WHERE e.kind IN ('prompt','agent_turn_started') AND e.created_at<=?) AS earliest,
           (SELECT max(x.cutoff_unix) FROM tracked c JOIN conversation_expired_ranges x USING(conversation_id)) AS expired
  `,
    [now, now],
  )!;
  const labels = new Map(
    sql
      .all<{ id: string; name: string }>('SELECT id,name FROM projects')
      .map((p) => [p.id, p.name]),
  );
  return periods.map((period) => {
    const projects = new Map<string | null, Bucket>();
    const home: Bucket = { intervals: new Map(), children: 0 };
    const bucket = (id: string | null) => {
      if (!projects.has(id)) projects.set(id, { intervals: new Map(), children: 0 });
      return projects.get(id)!;
    };
    const query_end_at = Math.min(now, period.end);
    let unknown_hours = false;
    for (const turn of turns) {
      if (
        turn.start > query_end_at ||
        turn.start >= period.end ||
        (turn.end ?? turn.start) < period.start ||
        (turn.end === period.start && turn.start < period.start)
      )
        continue;
      for (const group of [home, bucket(turn.project_id)]) {
        const used = group.intervals.get(turn.agent) ?? [];
        if (turn.end === null || turn.end < turn.start) unknown_hours = true;
        else used.push([Math.max(period.start, turn.start), Math.min(query_end_at, turn.end)]);
        group.intervals.set(turn.agent, used);
      }
    }
    for (const launch of launches) {
      if (launch.start < period.start || launch.start > query_end_at || launch.start >= period.end)
        continue;
      home.children++;
      bucket(launch.project_id).children++;
    }
    const known_from = Math.max(history.earliest ?? Infinity, history.expired ?? -Infinity);
    const unavailable = !home.intervals.size && !home.children && period.end <= known_from;
    const limitations: string[] = [];
    if (period.end > now) limitations.push('This period is still open.');
    if (period.start < known_from)
      limitations.push('Retained conversation history does not cover the whole period.');
    if (unknown_hours) limitations.push('Some work turns have no recorded duration.');
    return {
      date: period.date,
      query_start_at: period.start,
      query_end_at,
      unavailable_reason: unavailable
        ? 'No retained agent activity history covers this period.'
        : null,
      limitation: limitations.join(' ') || null,
      subagent_limitation: SUBAGENT_LIMITATION,
      total: unavailable ? null : summarize(home),
      projects: [...projects].map(([project_id, group]) => ({
        project_id,
        project: project_id === null ? 'No project' : (labels.get(project_id) ?? project_id),
        ...summarize(group),
      })),
    };
  });
}
