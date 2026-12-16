import { elapsedSecondsSince } from '../transcript';
import type { ConversationViewItem, ConversationViewTurn } from './contracts';

/** Task ends are absent from Focus. Adjacent turns leave no room for one. */
export function hasTurnGap(items: readonly ConversationViewItem[]) {
    let end: number | undefined;
    for (const item of items) {
        if (item.kind !== 'turn') continue;
        if (end !== undefined && item.order.sequence > end + 1) return true;
        end = item.changed_through_sequence;
    }
    return false;
}

/** Full history records task endings even though the turn duration stops at turn_ended.
 * Only the time between that ending and the next turn belongs to the finished turn. */
export function workEndTimes(items: readonly ConversationViewItem[]) {
    const ends = new Map<string, number>();
    let turn: string | null = null;
    for (const item of items) {
        if (item.kind === 'turn') turn = null;
        if (item.kind !== 'row') continue;
        if (item.row_kind === 'turn_ended') turn = item.turn_key;
        if (turn && item.row_kind === 'background_task_ended' && !item.turn_key)
            ends.set(turn, item.created_at * 1000);
    }
    return ends;
}

export function workDuration(turn: ConversationViewTurn, ends: ReadonlyMap<string, number>) {
    const end = ends.get(turn.key);
    return end !== undefined && turn.started_at_unix_milliseconds !== null
        ? elapsedSecondsSince(turn.started_at_unix_milliseconds, end)
        : turn.duration_seconds;
}
