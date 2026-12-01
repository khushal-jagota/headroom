import { describe, expect, it } from 'vitest';
import { reconcileDisplaySlots, viewSlotItem, type MessageDisplaySlot } from '../src/lib/conversation/displaySlots';
import type { SentMessage } from '../src/lib/conversation/sentMessages/fate';
import type { ConversationViewItem, ConversationViewRow } from '../src/lib/conversation/view/contracts';
// A delivered send stays in the ledger until its row is drawn, so it is passed until then.
const local: SentMessage = {messageId:'send',restored:false,conversationId:'c',content:[{piece:'text',text:'words'}],senderLabel:'owner',mode:'steer',sentAtUnixMilliseconds:1,fate:{kind:'delivered'}};
const row = (key: string, sequence: number, sender: string|null = null): ConversationViewRow => ({kind:'row',key,row_kind:sender?'prompt':'agent_message',sender_message_id:sender,source_sequence:sequence,order:{sequence,slot:0},changed_through_sequence:sequence,created_at:1,turn_key:null,work_group_key:null,fold_rule:'never',body:{kind:'inline',value:{kind:'agent_message',content:[{piece:'text',text:key}],to_owner:true}}});
const slotsOf = (previous: readonly MessageDisplaySlot[], items: readonly ConversationViewItem[], outgoing: readonly SentMessage[], end: number | null = null) =>
  reconcileDisplaySlots(previous, items, viewSlotItem, outgoing, new Set(), end);
describe('mounted message presentation',()=>{
 it('mounts a send at the end of the window, takes its record row place, and releases the slot at eviction',()=>{
   let slots=slotsOf([], [row('before',1)], [local]);
   expect(slots[1]?.order).toEqual({sequence:1.5,slot:0});
   slots=slotsOf(slots,[row('before',1),row('later',3)],[local]);
   expect(slots.map(s=>s.key)).toEqual(['record:before','send','record:later']);
   // The row is drawn and the ledger lets the send go: the slot keeps it, at the row's place.
   slots=slotsOf(slots,[row('before',1),row('later',3),row('received',4,'send')],[]);
   expect(slots.map(s=>s.key)).toEqual(['record:before','record:later','send']);
   expect(slots[2]?.order).toEqual({sequence:4,slot:0});
   expect(slots[2]?.item?.key).toBe('received');
   expect(slots.filter(s=>s.local!==null)).toHaveLength(1);
   slots=slotsOf(slots,[row('new-window',20)],[]);
   expect(slots.map(s=>s.key)).toEqual(['record:new-window']);
   // A window ending at 31 of a record at 163 placed the owner's send at 31.5, inside
   // history. It now sorts after every retained row.
   const behind=slotsOf([],[row('retained',31)],[local],163);
   expect(behind.map(s=>s.key)).toEqual(['record:retained','send']);
   expect(behind[1]?.order).toEqual({sequence:163.5,slot:0});
   // A window that already holds the newest row keeps placing the send at its end.
   expect(slotsOf([],[row('retained',31)],[local],20)[1]?.order).toEqual({sequence:31.5,slot:0});
 });
 it('keeps two sends in the order the owner sent them while the first takes its record row place',()=>{
   const second={...local,messageId:'second'};
   let slots=slotsOf([],[row('retained',31)],[local,second],163);
   expect(slots.map(s=>s.key)).toEqual(['record:retained','send','second']);
   expect(slots.map(s=>s.order)).toEqual([{sequence:31,slot:0},{sequence:163.5,slot:0},{sequence:163.5,slot:1}]);
   // The first send's row arrives at 164. Without a floor the second, still waiting at
   // 163.5, would be drawn above the message the owner sent before it.
   slots=slotsOf(slots,[row('retained',31),row('first',164,'send')],[local,second],164);
   expect(slots.map(s=>s.key)).toEqual(['record:retained','send','second']);
   expect(slots[1]?.order).toEqual({sequence:164,slot:0});
   expect(slots[2]?.order).toEqual({sequence:164,slot:1});
   slots=slotsOf(slots,[row('retained',31),row('first',164,'send'),row('next',165,'second')],[local,second],165);
   expect(slots.map(s=>s.order)).toEqual([{sequence:31,slot:0},{sequence:164,slot:0},{sequence:165,slot:0}]);
 });
 it('resends within the same slot and lets a send with no row leave',()=>{
   let slots=slotsOf([], [row('before',1)], [local]);
   slots=slotsOf(slots,[row('before',1),row('after',2)],[{...local,messageId:'retry',displayMessageId:'send'}]);
   expect(slots.map(s=>s.key)).toEqual(['record:before','send','record:after']);
   expect(slots[1]?.local?.messageId).toBe('retry');
   slots=slotsOf(slots,[row('before',1),row('after',2)],[local]);
   expect(slots[1]?.local?.messageId).toBe('send');
   expect(slotsOf(slots,[row('before',1)],[]).map(s=>s.key)).toEqual(['record:before']);
 });
 it('commits one slot in either transport/record order and retains record chronology on record-first admission',()=>{
   const before=row('before',1), received=row('received',2,'send'), after=row('after',3);
   const unresolved: SentMessage={...local,fate:{kind:'sending'}};
   let slots=slotsOf([], [before], [unresolved]);
   expect(slots.map(slot=>slot.key)).toEqual(['record:before','send']);
   slots=slotsOf(slots,[before],[local]);
   const placed=slots.find(slot=>slot.local)!;
   slots=slotsOf(slots,[before,received,after],[]);
   expect(slots.filter(slot=>slot.item?.kind==='row' && slot.item.sender_message_id==='send')).toHaveLength(1);
   expect(slots.find(slot=>slot.local)?.key).toBe(placed.key);
   expect(slots.find(slot=>slot.local)?.order).toEqual(received.order);
   slots=slotsOf([], [before,received,after],[unresolved]);
   expect(slots.map(slot=>slot.item?.key)).toEqual(['before','received','after']);
   const recordedSlot=slots.find(slot=>slot.local)!;
   slots=slotsOf(slots,[before,received,after],[local]);
   expect(slots.find(slot=>slot.local)?.key).toBe(recordedSlot.key);
   expect(slots.filter(slot=>slot.item?.kind==='row' && slot.item.sender_message_id==='send')).toHaveLength(1);
 });
 it('keeps the same transcript slot while a retry is queued or accepted',()=>{
   const original: SentMessage={...local,fate:{kind:'no_answer'}};
   const slots=slotsOf([],[],[original]);
   const retry: SentMessage={...local,messageId:'retry',displayMessageId:'send',fate:{kind:'sending'}};
   const queued: SentMessage={...retry,fate:{kind:'held',heldPromptId:null,position:1,count:0,queueReason:null}};
   const waiting = slotsOf(slots,[],[queued]);
   expect(waiting[0]?.key).toBe(slots[0]?.key);
   expect(waiting[0]?.local?.messageId).toBe('retry');
   const accepted=slotsOf(slots,[],[{...retry,fate:{kind:'accepted'}}]);
   expect(accepted).toHaveLength(1);
   expect(accepted[0]?.key).toBe(slots[0]?.key);
   expect(accepted[0]?.order).toEqual(slots[0]?.order);
   expect(accepted[0]?.local?.messageId).toBe('retry');
 });
});
