/** Read complete turn segments around the cursor. Only the requested page needs bodies. */
import type { ReadSql } from '../../../core/database/contracts.ts';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import { built_in_driver_of } from '../../../drivers/built_in_manifests.ts';
import { ConversationEventKind } from '../../events.ts';
import { conversation_event_payload_from_canonical_json as decode } from '../../record/codec.ts';
import { PROMPT_OUTCOMES } from '../../record/data/sender.ts';
import { launches_subagent, sends_panels_message } from '../../recognized_tool_calls.ts';
import { event_effect } from '../logic/effects.ts';
import {
  layout,
  belongs,
  shown_in,
  type Segment,
  type OpenTurn,
  type Source,
  type Candidate,
} from '../logic/layout.ts';
import type { ConversationViewLens, ViewHistoryScope, ViewPageCursor } from '../contracts.ts';
import { FACTS_VERSION } from '../../record/data/facts.ts';
import { TRANSCRIPT_KINDS, read_items, read_calls, type Fact } from './items.ts';
import { HISTORY_PAGE_ITEMS, TIMELINE_TURN_BATCH } from '../configuration.ts';

type Position = { sequence: number };
const calls = "kind IN ('tool_call_started','tool_call_finished')";

// A link or outcome can arrive in a different turn. Read only the task
// identities and positions once per selection, never once per launch.
function read_task_positions(sql: ReadSql, id: string) {
  const starts = new Map<string, number>();
  const launches = new Map<string, number>();
  const linked_runs = new Map<string, number>();
  const previous = new Map<number, number>();
  const next = new Map<number, number>();
  const rows = sql.all<
    Position & { kind: string; task: string; run_id: string | null; tool_call_id: string | null }
  >(
    `SELECT sequence,kind,json_extract(payload,'$.task_id') AS task,
      json_extract(payload,'$.run_id') AS run_id,json_extract(payload,'$.tool_call_id') AS tool_call_id
     FROM conversation_events WHERE conversation_id=? AND kind IN ('background_task_started','background_task_ended')
     ORDER BY sequence`,
    [id],
  );
  for (const { sequence, kind, task, run_id, tool_call_id } of rows) {
    const key = JSON.stringify([task, run_id]);
    const start = starts.get(key);
    if (kind === 'background_task_started') {
      if (tool_call_id) {
        launches.set(tool_call_id, sequence);
        if (run_id) {
          linked_runs.set(key, sequence);
          if (start !== undefined) previous.set(sequence, start);
        }
      } else if (linked_runs.has(key)) continue;
      starts.set(key, sequence);
    } else if (start !== undefined) {
      previous.set(sequence, start);
      // A late outcome supersedes an unreported removal for this run.
      if (run_id || !next.has(start)) next.set(start, sequence);
    }
  }
  return { launches, linked_runs, previous, next };
}

export function message_sequence(
  sql: ReadSql,
  id: string,
  sender: string,
  before = Number.MAX_SAFE_INTEGER,
) {
  return sql.get<Position>(
    `SELECT sequence FROM conversation_events WHERE conversation_id=? AND ${PROMPT_OUTCOMES}
   AND json_extract(payload,'$.sender_message_id')=? AND sequence<?
   AND (kind!='prompt_discarded' OR NOT coalesce(json_extract(payload,'$.withdrawn_for_edit'),0))
   ORDER BY sequence DESC LIMIT 1`,
    [id, sender, before],
  )?.sequence;
}

export class Selection {
  readonly sql: ReadSql;
  readonly id: string;
  readonly backend: BackendInstanceId;
  readonly latest: number;
  private readonly saved: boolean;
  private head?: Segment;
  private tasks?: ReturnType<typeof read_task_positions>;
  private task_positions() {
    return (this.tasks ??= read_task_positions(this.sql, this.id));
  }
  private prior?: OpenTurn;
  constructor(sql: ReadSql, id: string, prior?: OpenTurn, newest?: Segment) {
    this.prior = prior;
    this.sql = sql;
    this.id = id;
    const record = sql.get<{
      backend_key: BackendInstanceId;
      latest_sequence: number;
      through_sequence: number | null;
    }>(
      `SELECT backend_key,latest_sequence,through_sequence FROM conversations
       LEFT JOIN conversation_fact_state AS facts ON facts.conversation_id=conversations.conversation_id
         AND facts.version=?
       WHERE conversations.conversation_id=?`,
      [FACTS_VERSION, id],
    );
    if (!record) throw new Error('Conversation is absent');
    this.backend = record.backend_key;
    this.latest = record.latest_sequence;
    this.saved = record.through_sequence === this.latest;
    if (newest?.last === this.latest) this.head = newest;
  }
  private edge(sequence: number, older: boolean, count: number) {
    const comparison = older ? '<' : '>=',
      order = older ? 'DESC' : 'ASC';
    return (
      this.sql.get<Position>(
        `SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='turn_ended'
      AND sequence${comparison}? ORDER BY sequence ${order} LIMIT 1 OFFSET ?`,
        [this.id, sequence, count - 1],
      )?.sequence ?? (older ? 0 : this.latest)
    );
  }
  // These identities can outlive a turn. In particular a task can finish after
  // another turn starts. Only unmatched ends and still-open starts need the seek.
  private neighbor(fact: Pick<Source, 'sequence' | 'effect'>, previous: boolean) {
    const { lookup_kind, lookup_id } = fact.effect;
    let predicate: string;
    switch (lookup_kind) {
      case 'tool':
        predicate = `${calls} AND kind='tool_call_${previous ? 'started' : 'finished'}' AND json_extract(payload,'$.tool_call_id')=?`;
        break;
      case 'background_task':
        return (previous ? this.task_positions().previous : this.task_positions().next).get(
          fact.sequence,
        );
      case 'credential_request':
        predicate = "kind='credential_request' AND json_extract(payload,'$.request.request_id')=?";
        break;
      default:
        return;
    }
    const first = lookup_kind === 'credential_request' ? previous : !previous;
    return this.sql.get<Position>(
      `SELECT sequence FROM conversation_events WHERE conversation_id=? AND ${predicate}
      AND sequence${previous ? '<' : '>'}? ORDER BY sequence ${first ? 'ASC' : 'DESC'} LIMIT 1`,
      [this.id, lookup_id, fact.sequence],
    )?.sequence;
  }
  private partner(fact: Pick<Source, 'sequence' | 'effect'>, previous: boolean) {
    const { lookup_kind } = fact.effect;
    const match = this.neighbor(fact, previous);
    // A provider can reuse an ID in a later turn. A finish belongs only
    // to the nearest start, even if that start lies outside this page.
    if (
      !previous &&
      match !== undefined &&
      lookup_kind !== 'credential_request' &&
      this.neighbor({ sequence: match, effect: fact.effect }, true) !== fact.sequence
    )
      return;
    return match;
  }
  private resolve(events: Source[], first: number, last: number, prior?: OpenTurn) {
    const open = new Map<string, Source>();
    if (prior?.tool) open.set('tool:' + prior.tool.effect.lookup_id, prior.tool);
    for (const fact of events) {
      const { effect, sequence, payload } = fact;
      if (effect.sender_message_id) {
        const replacement = this.sql.get<Position>(
          `SELECT sequence FROM conversation_events WHERE conversation_id=? AND ${PROMPT_OUTCOMES}
          AND json_extract(payload,'$.sender_message_id')=? AND sequence>? AND (kind!='prompt_discarded' OR NOT coalesce(json_extract(payload,'$.withdrawn_for_edit'),0)) ORDER BY sequence LIMIT 1`,
          [this.id, effect.sender_message_id, sequence],
        );
        if (replacement) {
          fact.removed = true;
          fact.changed_sequence = replacement.sequence;
        }
      }
      if (effect.row_kind === 'prompt_refused' || effect.row_kind === 'prompt_uncertain') {
        const resend = this.sql.get<Position>(
          `SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='prompt'
          AND json_extract(payload,'$.reconciles_sequence') IS NOT NULL AND json_extract(payload,'$.reconciles_sequence')=? AND sequence>? ORDER BY sequence LIMIT 1`,
          [this.id, sequence, sequence],
        );
        if (resend) {
          fact.removed = true;
          fact.changed_sequence = resend.sequence;
        }
      }
      if (!effect.lookup_kind) continue;
      if (this.saved && !prior && effect.lookup_kind === 'tool') {
        // A provider can repeat a terminal update. The first finish releases
        // a send command, while the final outcome supplies the tool body.
        if (fact.sends_message) fact.first_finish = this.neighbor(fact, false);
        continue;
      }
      // A provisional copy never owns the result of a linked run, even if
      // the list arrived last. Leave the linked start in the open set.
      if (payload.kind === 'background_task_started' && payload.run_id && !payload.tool_call_id) {
        const linked = this.task_positions().linked_runs.get(effect.lookup_id!);
        if (linked !== undefined) {
          fact.removed = true;
          fact.changed_sequence = Math.max(sequence, linked);
          continue;
        }
      }
      const key = effect.lookup_kind + ':' + effect.lookup_id;
      if (effect.settlement) {
        const source = open.get(key);
        if (source) {
          source.settlement_sequence = source.changed_sequence = sequence;
          if (payload.kind === 'tool_call_finished') source.tool_status = payload.tool_call_status;
          if (
            (payload.kind === 'permission_answered' || payload.kind === 'user_input_answered') &&
            payload.fate === 'saved' &&
            payload.answer_id
          ) {
            const applied = this.sql.get<Position>(
              "SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='answer_applied' AND json_extract(payload,'$.answer_id')=? ORDER BY sequence DESC LIMIT 1",
              [this.id, payload.answer_id],
            );
            source.changed_sequence = Math.max(
              sequence,
              applied?.sequence ?? 0,
              events.at(-1)?.payload.kind === 'turn_ended' ? last : 0,
            );
          }
          if (effect.lookup_kind === 'user_input') open.delete(key);
          effect.row_kind = null;
          continue;
        }
        if (first > 1 && this.partner(fact, true) !== undefined) {
          effect.row_kind = null;
          continue;
        }
        if (effect.lookup_kind !== 'credential_request') continue;
      }
      open.set(key, fact);
    }
    if (last < this.latest)
      for (const fact of open.values()) {
        // A named run can receive its actual outcome after a list removed it.
        const exactRun = fact.payload.kind === 'background_task_started' && !!fact.payload.run_id;
        if (
          !exactRun &&
          fact.settlement_sequence !== null &&
          fact.effect.lookup_kind !== 'credential_request'
        )
          continue;
        const next = this.partner(fact, false);
        if (next !== undefined) {
          fact.settlement_sequence = next;
          fact.changed_sequence = next;
        }
      }
    // The linked task owns the row, including when its link arrived after
    // the launch result or a list already reported the same run.
    for (const fact of events) {
      const p = fact.payload;
      if (p.kind !== 'tool_call_started' || !fact.subagent) continue;
      const linked = this.task_positions().launches.get(p.tool_call_id);
      if (linked !== undefined) {
        fact.removed = true;
        fact.changed_sequence = Math.max(fact.changed_sequence, linked);
      }
    }
    return layout(first, last, events, prior);
  }
  private sources(first: number, last: number, raw = false, target?: number, after?: number) {
    if (this.saved && !raw) {
      const rule = built_in_driver_of(this.backend)?.recorded_subagent_launches;
      return this.decode_sources(
        read_items(
          this.sql,
          this.id,
          first,
          last,
          rule?.kind === 'completed_tool' ? rule.titles : [],
          target,
          after,
        ),
      );
    }
    const facts = this.sql.all<Fact>(
      `SELECT sequence,created_at,kind,
        CASE WHEN kind='tool_call_finished' THEN json_remove(payload,'$.detail') ELSE payload END AS payload
        FROM conversation_events
      WHERE conversation_id=? AND sequence BETWEEN ? AND ? AND ${TRANSCRIPT_KINDS} ORDER BY sequence`,
      [this.id, first, last],
    );
    return this.decode_sources(facts);
  }
  private decode_sources(facts: Fact[]) {
    return facts.map((row): Source => {
      const payload = decode(row.kind, row.payload);
      const subagent =
        (payload.kind === 'tool_call_started' || payload.kind === 'background_task_started') &&
        launches_subagent(payload, this.backend);
      return {
        payload,
        sequence: row.sequence,
        created_at: row.created_at,
        subagent,
        sends_message: payload.kind === 'tool_call_started' && sends_panels_message(payload),
        effect: event_effect(payload, subagent),
        settlement_sequence: row.result_sequence ?? null,
        tool_status: row.outcome ?? null,
        changed_sequence: row.result_sequence ?? row.sequence,
        skipped_calls: row.skipped_calls ?? 0,
        removed: false,
      };
    });
  }
  private batch(
    sequence: number,
    older: boolean,
    count: number,
    target?: number,
    after?: number,
  ): Segment[] {
    const first = this.edge(sequence, true, older ? count : 1) + 1;
    const last = this.edge(sequence, false, older ? 1 : count);
    // Status, the initial page and its reverse cursor can all touch the
    // newest turn. Only reuse a complete turn, never a live continuation.
    const head =
      !this.prior &&
      last === this.latest &&
      after === undefined &&
      (!target || this.head?.rows.has(target))
        ? this.head
        : undefined;
    if (head && first === head.first) return [head];
    const end = head ? head.first - 1 : last;
    let start = first,
      events: Source[] = [];
    const segments: Segment[] = [];
    for (const row of this.sources(first, end, false, target, after)) {
      events.push(row);
      if (row.payload.kind === 'turn_ended') {
        segments.push(this.resolve(events, start, row.sequence));
        events = [];
        start = row.sequence + 1;
      }
    }
    if (start <= end) segments.push(this.resolve(events, start, end));
    if (head) segments.push(head);
    else if (!this.prior && last === this.latest) this.head = segments.at(-1);
    return segments;
  }
  at(sequence: number) {
    if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > this.latest) return;
    return this.batch(sequence, true, 1, sequence)[0];
  }
  // If a whole batch is silent, seek to the next possible Focus or Team row.
  // This is a superset: layout still decides about retries, send commands, and
  // turns. A completed silent turn cannot have a Focus head by itself.
  private nextShown(sequence: number, older: boolean, lens: 'focus' | 'team') {
    const comparison = older ? '<=' : '>=',
      order = older ? 'DESC' : 'ASC';
    let next = older ? 0 : this.latest;
    const subagents = built_in_driver_of(this.backend)?.recorded_subagent_launches;
    for (const kind of Object.values(ConversationEventKind)) {
      let condition = '',
        index = '';
      switch (kind) {
        case 'tool_call_finished':
        case 'agent_message':
        case 'model_changed':
        case 'token_usage':
        case 'context_compacted':
        case 'plan_updated':
        case 'answer_applied':
        case 'dangerous_mode_released':
        case 'explicit_reply_missing':
          continue;
        case 'message_to_agent':
        case 'proposal_filed':
        case 'proposal_decided':
          if (lens === 'focus') continue;
          break;
        case 'tool_call_started':
          if (subagents?.kind !== 'completed_tool') continue;
          condition = "AND json_extract(payload,'$.title') IN (SELECT value FROM json_each(?))";
          break;
        case 'prompt':
        case 'turn_ended':
          index = 'INDEXED BY conversation_event_boundary';
          condition =
            "AND kind IN ('prompt','turn_ended') AND " +
            (kind === 'prompt'
              ? "(json_extract(payload,'$.sender.kind') IS NOT NULL OR json_extract(payload,'$.sender_label')='owner' OR json_extract(payload,'$.step_decisions') IS NOT NULL)"
              : "json_extract(payload,'$.ending')<>'completed'");
      }
      const parameters = [this.id, kind, sequence];
      if (kind === 'tool_call_started' && subagents?.kind === 'completed_tool')
        parameters.push(JSON.stringify(subagents.titles));
      const match = this.sql.get<Position>(
        `SELECT sequence FROM conversation_events ${index}
        WHERE conversation_id=? AND kind=? AND sequence${comparison}? ${condition} ORDER BY sequence ${order} LIMIT 1`,
        parameters,
      );
      if (match) next = older ? Math.max(next, match.sequence) : Math.min(next, match.sequence);
    }
    // A forward seek always visits the open turn, even without a visible prompt.
    return next;
  }
  *segments(
    sequence: number,
    older = true,
    lens?: ConversationViewLens,
    after?: number,
  ): Generator<Segment> {
    while (sequence > 0 && sequence <= this.latest) {
      const records = this.batch(sequence, older, TIMELINE_TURN_BATCH, undefined, after);
      if (older) records.reverse();
      yield* records;
      const edge = records.at(-1)!;
      sequence = older ? edge.first - 1 : edge.last + 1;
      if (
        lens !== undefined &&
        lens !== 'full' &&
        sequence > 0 &&
        sequence <= this.latest &&
        !records.some(
          (s) => s.turn?.focus_head || [...s.rows.values()].some((r) => shown_in(r.effect, lens)),
        )
      )
        sequence = this.nextShown(sequence, older, lens);
    }
  }
  // Common streaming events extend a turn without revisiting its prefix.
  // A retry, paired send, late settlement or turn boundary can change
  // earlier rows. In those cases use the ordinary complete turn read.
  private extend(prior: OpenTurn) {
    const events = this.sources(prior.last + 1, this.latest, true);
    let tool =
      prior.tool?.settlement_sequence === null &&
      (!prior.tool.work_group_key || prior.group?.key === prior.tool.work_group_key)
        ? prior.tool.effect.lookup_id
        : null;
    for (const e of events) {
      switch (e.payload.kind) {
        case 'prompt': {
          // A new steer extends this turn. A replacement can remove a prior
          // row and must go through the ordinary layout and repair pass.
          const p = e.payload;
          if (
            p.mode !== 'steer' ||
            p.reconciles_sequence ||
            (p.sender_message_id &&
              message_sequence(this.sql, this.id, p.sender_message_id, e.sequence))
          )
            return;
          break;
        }
        case 'tool_call_started':
          if (e.sends_message) return;
          tool = e.payload.tool_call_id;
          break;
        case 'tool_call_finished':
          if (e.payload.tool_call_id !== tool) return;
          tool = null;
          break;
        case 'agent_message':
        case 'message_to_owner':
        case 'message_to_agent':
        case 'token_usage':
        case 'context_compacted':
        case 'model_changed':
        case 'system_notice':
          break;
        default:
          return;
      }
    }
    return this.resolve(events, prior.first, this.latest, prior);
  }

  newest() {
    return (this.head ??=
      (this.prior && this.prior.last <= this.latest ? this.extend(this.prior) : undefined) ??
      (this.latest ? this.batch(this.latest, true, 1, undefined, this.prior?.last)[0] : undefined));
  }
  *recent(lens: ConversationViewLens) {
    const newest = this.newest();
    if (!newest) return;
    yield newest;
    yield* this.segments(newest.first - 1, true, lens);
  }
  latestTurn(lens: ConversationViewLens) {
    for (const segment of this.recent(lens))
      if (segment.turn && (lens === 'full' || segment.turn.focus_head)) return segment.turn;
    return null;
  }
  *members(
    lens: ConversationViewLens,
    scope: ViewHistoryScope,
    stopped: boolean,
    cursor: ViewPageCursor | null,
    older: boolean,
  ): Generator<[Segment, Candidate]> {
    const selected = scope.kind === 'timeline' ? null : this.at(Number(scope.key?.split(':e')[1]));
    const sequence = cursor?.order.sequence ?? (older ? this.latest : 1);
    const segments =
      selected === null
        ? this.segments(
            older ? Math.min(sequence, this.latest) : Math.max(sequence, 1),
            older,
            lens,
          )
        : selected
          ? [selected]
          : [];
    for (const s of segments) {
      if (scope.kind === 'work_group' && s.compact) {
        const group = s.groups.get(scope.key!);
        if (!group) return;
        // The layout already has the edges and all exceptional calls. Fill
        // only the missing part of the requested page, never the entire run.
        const items = [...group.entries];
        if (older) items.reverse();
        for (const [index, row] of items.entries()) {
          if (!cursor || (older ? row.sequence < sequence : row.sequence > sequence)) {
            yield [s, call_candidate(row)];
          }
          const next = items[index + 1];
          if (!next || !(older ? row : next).skipped_calls) continue;
          const lo = Math.max(
            (older ? next : row).sequence + 1,
            older ? 0 : sequence + (cursor ? 1 : 0),
          );
          const hi = Math.min(
            (older ? row : next).sequence - 1,
            older ? sequence - (cursor ? 1 : 0) : this.latest,
          );
          if (hi < lo) continue;
          const rows = this.decode_sources(
            read_calls(this.sql, this.id, lo, hi, older, HISTORY_PAGE_ITEMS + 1),
          );
          for (const call of rows) {
            s.rows.set(call.sequence, {
              ...call,
              row_kind: 'tool_call',
              turn_key: row.turn_key,
              work_group_key: row.work_group_key,
              turn_ending_sequence: row.turn_ending_sequence,
              changed_sequence: Math.max(s.repair, call.changed_sequence),
            });
            yield [s, call_candidate(call)];
          }
        }
        return;
      }
      const items = s.candidates;
      for (let i = 0; i < items.length; i++) {
        const c = items[older ? items.length - 1 - i : i];
        if (cursor) {
          const cmp = c.sequence - sequence || c.slot - cursor.order.slot;
          if (older ? cmp >= 0 : cmp <= 0) continue;
        }
        if (belongs(s, c, lens, scope, stopped)) yield [s, c];
      }
    }
  }

  // A tail must revisit an earlier segment when a new fact changes a row there.
  *affected(after: number) {
    const visited = new Set<number>();
    if (after >= this.latest) return;
    const current =
      this.head &&
      after >= this.head.first - 1 &&
      (!this.head.compact || this.prior?.last === after)
        ? [this.head]
        : this.segments(after + 1, false, undefined, after);
    for (const s of current) {
      yield s.compact && s.repair > after ? this.batch(s.first, true, 1, undefined, 0)[0] : s;
      if (s.first <= 1) continue;
      const prior = new Set<number>();
      const events = this.sql.all<Fact>(
        `SELECT kind,sequence,CASE WHEN kind='tool_call_finished' THEN json_remove(payload,'$.detail') ELSE payload END AS payload FROM conversation_events WHERE conversation_id=? AND sequence BETWEEN ? AND ?
        AND kind IN ('prompt','prompt_delivery_refused','prompt_delivery_uncertain','prompt_discarded','tool_call_finished','background_task_started','background_task_ended','credential_request','answer_applied')`,
        [this.id, Math.max(after + 1, s.first), s.last],
      );
      for (const row of events) {
        const payload = decode(row.kind, row.payload);
        const effect = event_effect(payload);
        if (effect.sender_message_id)
          prior.add(
            message_sequence(this.sql, this.id, effect.sender_message_id, row.sequence) ?? 0,
          );
        if (effect.reconciles_sequence) prior.add(effect.reconciles_sequence);
        if (payload.kind === 'background_task_started' && payload.tool_call_id) {
          prior.add(
            this.partner(
              {
                sequence: row.sequence,
                effect: { ...effect, lookup_kind: 'tool', lookup_id: payload.tool_call_id },
              },
              true,
            ) ?? 0,
          );
          prior.add(this.partner({ sequence: row.sequence, effect }, true) ?? 0);
        }
        if (this.saved && effect.lookup_kind === 'tool' && effect.settlement) {
          const linked = this.sql.get<Position>(
            'SELECT sequence FROM conversation_fact_items WHERE conversation_id=? AND result_sequence=?',
            [this.id, row.sequence],
          );
          if (linked) prior.add(linked.sequence);
        } else if (effect.settlement)
          prior.add(this.partner({ sequence: row.sequence, effect }, true) ?? 0);
        if (payload.kind === 'answer_applied')
          prior.add(
            this.sql.get<Position>(
              "SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind IN ('permission_answered','user_input_answered') AND json_extract(payload,'$.answer_id')=? ORDER BY sequence DESC LIMIT 1",
              [this.id, payload.answer_id],
            )?.sequence ?? 0,
          );
      }
      for (const seq of prior) {
        if (!seq || seq >= s.first || seq > after) continue;
        const old = this.batch(seq, true, 1, seq, after)[0];
        if (old && old.last <= after && !visited.has(old.first)) {
          visited.add(old.first);
          yield old.compact && old.repair > after ? this.batch(seq, true, 1, undefined, 0)[0] : old;
        }
      }
    }
  }
}

function call_candidate(call: Source): Candidate {
  return {
    kind: 'row',
    changes_focus: true,
    changes_team: true,
    key: 'e' + call.sequence,
    sequence: call.sequence,
    slot: 1,
    changed_sequence: call.changed_sequence,
    removed: false,
  };
}
