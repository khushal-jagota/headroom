import type { SentMessage } from './sentMessages/fate';
import { isMessageOutcomeRowKind } from './sentMessages/fate';
import type { ConversationViewItem, ViewOrder } from './view/contracts';

/** What the slot ledger needs from a record item: its key, its place, and which sent message
 *  it answers for, if any. */
export type SlotItem = { key: string; order: ViewOrder; messageId: string | null };

export type MessageDisplaySlot<T = ConversationViewItem> = {
  key: string;
  order: ViewOrder;
  item: T | null;
  local: SentMessage | null;
};
export function isMessageRow(item: ConversationViewItem): boolean {
  return item.kind === 'row' && isMessageOutcomeRowKind(item.row_kind);
}
export function viewSlotItem(item: ConversationViewItem): SlotItem {
  return { key: item.key, order: item.order, messageId: item.kind === 'row' && isMessageRow(item) ? item.sender_message_id : null };
}
/** Only locally drawn messages retain an order. Historical rows keep server chronology.
 * The caller discards this small mounted ledger with its conversation.
 *
 * A slot keeps a sent message in one place from the moment it is drawn until its record row
 * takes the slot over. A sent message that leaves the ledger with no row has left for good.
 *
 * ``conversationEndSequence`` is the record's own latest sequence, which the reader holds
 * as its coverage. A locally drawn send takes its place from there, because the retained
 * window can end far behind the record and a send placed at that end lands inside
 * history, where the owner never sees it. */
export function reconcileDisplaySlots<T>(previous: readonly MessageDisplaySlot<T>[], items: readonly T[], identify: (item: T) => SlotItem, outgoing: readonly SentMessage[], withdrawnDisplayIds: ReadonlySet<string> = new Set(), conversationEndSequence: number | null = null): MessageDisplaySlot<T>[] {
  const known = items.map(item => ({ item, slot: identify(item) }));
  const bySender = new Map(known.flatMap(entry => entry.slot.messageId ? [[entry.slot.messageId, entry] as const] : []));
  const locals = new Map(outgoing.map(m => [m.displayMessageId ?? m.messageId, m]));
  const claimed = new Set<string>();
  const slots: MessageDisplaySlot<T>[] = [];
  for (const old of previous) {
    if (old.local === null || withdrawnDisplayIds.has(old.key)) continue;
    const local = locals.get(old.key) ?? old.local;
    const entry = bySender.get(local.messageId) ?? null;
    // A received row that leaves retention takes its presentation state with it.
    if (!locals.has(old.key) && entry === null) continue;
    if (entry) claimed.add(entry.slot.key);
    slots.push({ ...old, local, item: entry?.item ?? null, order: entry?.slot.order ?? old.order });
    locals.delete(old.key);
  }
  // Coverage is 0 until the first page arrives, so the window's end stays the fallback.
  const end = Math.max(known.at(-1)?.slot.order.sequence ?? 0, conversationEndSequence ?? 0);
  let offset = 0;
  for (const [key, local] of locals) {
    const entry = bySender.get(local.messageId) ?? null;
    if (entry) claimed.add(entry.slot.key);
    slots.push({ key, local, item: entry?.item ?? null, order: entry?.slot.order ?? { sequence: end + 0.5, slot: offset++ } });
  }
  // The owner's own messages keep the order they were sent in. A slot that takes its
  // record row's place must not leave a message sent after it drawn above it.
  let floor: ViewOrder | null = null;
  for (const slot of slots) {
    if (floor !== null && (slot.order.sequence < floor.sequence
        || slot.order.sequence === floor.sequence && slot.order.slot <= floor.slot))
      slot.order = { sequence: floor.sequence, slot: floor.slot + 1 };
    floor = slot.order;
  }
  for (const { item, slot } of known) if (!claimed.has(slot.key)) slots.push({key: `record:${slot.key}`, order: slot.order, item, local: null});
  return slots.sort((a,b) => a.order.sequence-b.order.sequence || a.order.slot-b.order.slot);
}
