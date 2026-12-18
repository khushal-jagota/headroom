/** Turn boundaries enclose the rows that can share a heading or a run of calls. */
import type { ConversationEventPayload, ConversationTurnEnding } from '../../events.ts';
import type { ConversationViewLens, ViewHistoryScope, ViewRowKind } from '../contracts.ts';
import { opens_focus_turn, sent_at_milliseconds } from './bodies.ts';
import type { ToolRunCounts } from '../../../../web/src/lib/conversation/toolRunKind.ts';
import type { EventEffect } from '../projection_contracts.ts';

export interface Source {
  sequence: number;
  created_at: number;
  payload: ConversationEventPayload;
  effect: EventEffect;
  subagent: boolean;
  sends_message: boolean;
  settlement_sequence: number | null;
  tool_status: 'completed' | 'failed' | null;
  changed_sequence: number;
  removed: boolean;
  skipped_calls?: number;
  first_finish?: number;
}
export interface RowRecord extends Source {
  row_kind: ViewRowKind;
  turn_key: string | null;
  work_group_key: string | null;
  turn_ending_sequence: number | null;
}
export interface TurnRecord {
  key: string;
  source_sequence: number;
  created_at: number;
  started_at_milliseconds: number;
  ending_sequence: number | null;
  ending: ConversationTurnEnding | null;
  ended_at: number | null;
  full_message_count: number;
  focus_message_count: number;
  latest_full_message_sequence: number | null;
  latest_focus_message_sequence: number | null;
  tool_call_count: number;
  changed_sequence: number;
  focus_head: boolean;
}
export interface GroupRecord {
  key: string;
  source_sequence: number;
  changed_sequence: number;
  turn_key: string | null;
  entry_count: number;
  entries: RowRecord[];
  prefix?: ToolRunCounts;
  ending_sequence: number | null;
}
export interface Candidate {
  kind: 'row' | 'turn' | 'work_group';
  changes_focus: boolean;
  changes_team: boolean;
  key: string;
  sequence: number;
  slot: number;
  changed_sequence: number;
  removed: boolean;
}
export interface Segment {
  first: number;
  last: number;
  rows: Map<number, RowRecord>;
  groups: Map<string, GroupRecord>;
  turn: TurnRecord | null;
  candidates: Candidate[];
  pending_send: boolean;
  compact: boolean;
  repair: number;
}

// A command can arrive on either side of the message it sent. An unmatched
// finish releases the command, so a failed invocation stays visible.
function pair_messages(events: Source[], last: number) {
  const calls = new Map<string, Source>();
  let messages = 0;
  function expire(through: number) {
    for (const [id, call] of calls)
      if (call.first_finish && call.first_finish <= through) calls.delete(id);
  }
  for (const event of events) {
    const p = event.payload;
    if (p.kind === 'tool_call_started' && event.sends_message) {
      if (messages) {
        messages--;
        event.removed = true;
      } else calls.set(p.tool_call_id, event);
    } else if (p.kind === 'tool_call_finished') calls.delete(p.tool_call_id);
    else if (
      (p.kind === 'message_to_agent' || p.kind === 'message_to_owner') &&
      p.sender.kind !== 'owner'
    ) {
      expire(event.sequence);
      const first = calls.entries().next().value;
      if (first) {
        first[1].removed = true;
        first[1].changed_sequence = event.sequence;
        calls.delete(first[0]);
      } else messages++;
    }
  }
  expire(last);
  return calls.size > 0;
}

// A subscription only needs the rows that can still contribute to status or
// the next run of calls. Historical pages always start from the event record.
export interface OpenTurn {
  first: number;
  last: number;
  turn: TurnRecord;
  rows: Map<number, RowRecord>;
  group?: GroupRecord;
  tool?: RowRecord;
}

export function layout(first: number, last: number, events: Source[], prior?: OpenTurn): Segment {
  const pending_send = pair_messages(events, last);
  const rows = new Map<number, RowRecord>(prior?.rows),
    groups = new Map<string, GroupRecord>();
  const candidates: Candidate[] = [];
  let turn: TurnRecord | null = prior?.turn ?? null,
    group: GroupRecord | null = prior?.group ?? null;
  if (group) groups.set(group.key, group);
  if (prior?.tool && prior.tool.changed_sequence > prior.last) {
    const tool = prior.tool;
    candidates.push({
      kind: 'row',
      changes_focus: true,
      changes_team: true,
      key: 'e' + tool.sequence,
      sequence: tool.sequence,
      slot: 1,
      changed_sequence: tool.changed_sequence,
      removed: false,
    });
  }
  const end = events.at(-1);
  const ending = end?.payload.kind === 'turn_ended' ? end : null;
  const opening = events.find((e) => e.effect.opens_turn && !e.removed)?.sequence;
  // A removed boundary can join runs on either side of it. Refresh the whole
  // affected segment in the same live frame as the removal.
  let repair = 0;
  for (const e of events)
    if (e.removed && e.changed_sequence > e.sequence) repair = Math.max(repair, e.changed_sequence);
  for (const event of events) {
    const { payload, sequence, created_at, effect } = event;
    const { row_kind } = effect;
    if (!row_kind) continue;
    const changed = Math.max(repair, sequence);
    const row: RowRecord = {
      ...event,
      row_kind,
      turn_key: turn?.key ?? null,
      work_group_key: null,
      turn_ending_sequence: turn ? (ending?.sequence ?? null) : null,
      changed_sequence: Math.max(changed, event.changed_sequence),
    };
    if (!event.removed) {
      rows.set(sequence, row);
      if (row_kind === 'tool_call' && !event.subagent) {
        if (!group) {
          group = {
            key: `work:e${sequence}`,
            source_sequence: sequence,
            changed_sequence: changed,
            turn_key: row.turn_key,
            entry_count: 0,
            entries: [],
            ending_sequence: opening && sequence < opening ? null : (ending?.sequence ?? null),
          };
          groups.set(group.key, group);
        }
        const count = 1 + (row.skipped_calls ?? 0);
        group.entry_count += count;
        group.entries.push(row);
        group.changed_sequence = Math.max(changed, group.ending_sequence ?? 0);
        row.work_group_key = group.key;
        if (turn) {
          turn.tool_call_count += count;
          turn.changed_sequence = changed;
        }
      } else if (row_kind !== 'token_usage') group = null;
      if (row_kind === 'agent_message' && turn) {
        turn.full_message_count++;
        turn.latest_full_message_sequence = sequence;
        if (effect.focus_visible) {
          turn.focus_message_count++;
          turn.latest_focus_message_sequence = sequence;
        }
        turn.changed_sequence = changed;
      }
      if (
        !turn &&
        effect.opens_turn &&
        (payload.kind === 'prompt' || payload.kind === 'agent_turn_started')
      ) {
        turn = {
          key: `turn:e${sequence}`,
          source_sequence: sequence,
          created_at,
          started_at_milliseconds:
            payload.kind === 'prompt'
              ? sent_at_milliseconds(payload, created_at)
              : created_at * 1000,
          ending_sequence: null,
          ending: null,
          ended_at: null,
          full_message_count: 0,
          focus_message_count: 0,
          latest_full_message_sequence: null,
          latest_focus_message_sequence: null,
          tool_call_count: 0,
          changed_sequence: changed,
          focus_head: true,
        };
      } else if (turn && payload.kind === 'turn_ended') {
        turn.ending_sequence = sequence;
        turn.ending = payload.ending;
        turn.ended_at = created_at;
        turn.focus_head =
          turn.focus_message_count > 0 ||
          payload.ending !== 'completed' ||
          opens_focus_turn(rows.get(turn.source_sequence)?.payload);
        turn.changed_sequence = changed;
      }
    }
    candidates.push({
      kind: 'row',
      changes_focus: effect.focus_visible || row_kind === 'tool_call',
      changes_team: effect.team_visible || row_kind === 'tool_call',
      key: `e${sequence}`,
      sequence,
      slot: row_kind === 'tool_call' ? 1 : 0,
      changed_sequence: row.changed_sequence,
      removed: event.removed,
    });
  }
  if (turn)
    candidates.push({
      kind: 'turn',
      changes_focus: true,
      changes_team: true,
      key: turn.key,
      sequence: turn.source_sequence,
      slot: 1,
      changed_sequence: turn.changed_sequence,
      removed: false,
    });
  for (const g of groups.values())
    candidates.push({
      kind: 'work_group',
      changes_focus: true,
      changes_team: true,
      key: g.key,
      sequence: g.source_sequence,
      slot: 0,
      changed_sequence: g.changed_sequence,
      removed: false,
    });
  candidates.sort((a, b) => a.sequence - b.sequence || a.slot - b.slot);
  return {
    first,
    last,
    turn,
    groups,
    rows,
    candidates,
    pending_send,
    compact: events.some((e) => e.skipped_calls),
    repair,
  };
}

/** Whether a lens shows this row on its own, outside a run of calls. */
export function shown_in(effect: EventEffect, lens: ConversationViewLens): boolean {
  if (lens === 'full') return true;
  return lens === 'team' ? effect.team_visible : effect.focus_visible;
}
/** Whether a lens hears a change to this member. Full hears every change. */
export function changes_lens(candidate: Candidate, lens: ConversationViewLens): boolean {
  if (lens === 'full') return true;
  return lens === 'team' ? candidate.changes_team : candidate.changes_focus;
}

/**
 * Whether a lens draws this segment's turn line. A turn's gap and its line go together: when
 * a lens draws any row of the turn, it draws the line that ends it too. Full draws every turn.
 * Focus and Team also draw a turn that a person or an agent opened or that spoke to the owner
 * (its Focus head), and leave out a turn they draw nothing of.
 */
export function turn_drawn_in(s: Segment, lens: ConversationViewLens): boolean {
  const turn = s.turn;
  if (!turn) return false;
  if (lens === 'full' || turn.focus_head) return true;
  for (const row of s.rows.values())
    if (
      (row.turn_key === turn.key || row.sequence === turn.source_sequence) &&
      !row.work_group_key &&
      shown_in(row.effect, lens)
    )
      return true;
  return false;
}

// Pages and live changes must admit exactly the same members.
export function belongs(
  s: Segment,
  item: Candidate,
  lens: ConversationViewLens,
  scope: ViewHistoryScope,
  stopped: boolean,
) {
  if (item.removed) return false;
  const full = lens === 'full';
  if (item.kind === 'turn') return scope.kind === 'timeline' && turn_drawn_in(s, lens);
  if (item.kind === 'work_group') {
    const group = s.groups.get(item.key)!;
    return scope.kind === 'timeline' ? full : scope.kind === 'turn' && group.turn_key === scope.key;
  }
  const row = s.rows.get(item.sequence)!;
  if (scope.kind === 'work_group') return row.work_group_key === scope.key;
  if (scope.kind === 'turn')
    return (
      full &&
      row.turn_key === scope.key &&
      row.row_kind === 'agent_message' &&
      !row.effect.focus_visible &&
      item.sequence !== s.turn?.latest_full_message_sequence
    );
  if (!row.work_group_key) return shown_in(row.effect, lens);
  const group = s.groups.get(row.work_group_key)!;
  return (
    full &&
    group.entries.at(-1) === row &&
    (group.entry_count === 1 || (!group.ending_sequence && (!stopped || !group.turn_key)))
  );
}
