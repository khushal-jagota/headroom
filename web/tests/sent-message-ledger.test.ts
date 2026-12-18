/**
 * The sent-message ledger: one fate per message, moved by one reducer.
 *
 * Risk: a message shows the wrong state, shows twice, or disappears, because one of its
 * inputs moves it the wrong way. This replaces the tests of the copies the ledger removed
 * (the outgoing list, the transcript merge, the composer queue and Review's attempts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  belongsInQueueTray, homeHasTheSend, reduceSentMessages, sentMessageNote,
  type SentMessage, type SentMessageFate, type SentMessageInput
} from '../src/lib/conversation/sentMessages/fate';
import { FILE_GONE_NOTE, SentMessageLedger, UPLOAD_RETRY_WAITS_MILLISECONDS } from '../src/lib/conversation/sentMessages/ledger.svelte';
import type { PendingAttachment, VideoUploadAdapter, VideoUploadStatus } from '../src/lib/conversation/videoUploads/contracts';
import { recallSentMessages, resetSentMessageBytesForTest, saveSentMessages, setSentMessageFileStoreForTest } from '../src/lib/conversation/sentMessages/store';
import { SEND_DEADLINE_MILLISECONDS } from '../src/lib/conversation/outgoing';
import type { HeldPrompt, PendingMessage } from '../src/lib/conversation/wire';

function message(fate: SentMessageFate, extra: Partial<SentMessage> = {}): SentMessage {
  const messageId = extra.messageId ?? 'm';
  return {
    messageId, restored: false, conversationId: 'c', content: [{ piece: 'text', text: 'words' }], senderLabel: 'owner',
    mode: 'queue', sentAtUnixMilliseconds: 1,
    request: { conversation_id: 'c', sender_label: 'owner', mode: 'queue', sender_message_id: messageId, sent_at_unix_milliseconds: 1 },
    fate, ...extra
  };
}
const fateAfter = (start: SentMessageFate, input: SentMessageInput) =>
  reduceSentMessages({ messages: [message(start)], settledIds: [] }, input).messages[0]?.fate ?? null;
const answer = (fate: object): SentMessageInput => ({ kind: 'answer', messageId: 'm', answer: { conversation_id: 'c', ...fate } as never });
const held = (heldPromptId: string | null, position: number, count: number): SentMessageFate =>
  ({ kind: 'held', heldPromptId, position, count, queueReason: null });

describe('one input moves one fate', () => {
  it.each<[string, SentMessageFate, SentMessageInput, unknown]>([
    ['home accepts a send', { kind: 'sending' }, answer({ fate: 'accepted' }), { kind: 'accepted' }],
    ['home queues a send for a busy agent', { kind: 'sending' }, answer({ fate: 'queued', queue_position: 2 }), held(null, 2, 0)],
    ['the agent takes a send', { kind: 'sending' }, answer({ fate: 'started' }), { kind: 'delivered' }],
    ['the server refuses a send', { kind: 'sending' }, answer({ fate: 'refused', refusal_reason: 'conversation_closed' }), expect.objectContaining({ kind: 'refused' })],
    ['nobody confirms a send', { kind: 'sending' }, answer({ fate: 'uncertain' }), { kind: 'uncertain' }],
    ['an accept never moves a held message back', held('h', 1, 2), answer({ fate: 'accepted' }), held('h', 1, 2)],
    ['a settled message stays settled', { kind: 'delivered' }, answer({ fate: 'accepted' }), { kind: 'delivered' }],
    ['a request ends with no answer', { kind: 'sending' }, { kind: 'no_answer', messageId: 'm' }, { kind: 'no_answer' }],
    ['home has no record of a checked message', { kind: 'checking' }, { kind: 'owner_send', messageId: 'm', outcome: null }, { kind: 'no_answer', neverArrived: true }],
    ['home has no record of a send that had no answer', { kind: 'no_answer' }, { kind: 'owner_send', messageId: 'm', outcome: null }, { kind: 'no_answer', neverArrived: true }],
    ['home holds a message that had no answer', { kind: 'no_answer' },
      { kind: 'owner_send', messageId: 'm', outcome: { message_id: 'm', conversation_id: 'c', outcome: 'pending', refusal_reason: null, reason: null } }, { kind: 'accepted' }],
    ['home dropped a message on purpose', { kind: 'accepted' },
      { kind: 'owner_send', messageId: 'm', outcome: { message_id: 'm', conversation_id: 'c', outcome: 'discarded', refusal_reason: null, reason: null } }, null],
    ['the record has its prompt', { kind: 'accepted' }, { kind: 'receipts', receipts: [{ sender_message_id: 'm', fate: 'prompt' }] }, { kind: 'delivered' }],
    ['the record discarded it', { kind: 'accepted' }, { kind: 'receipts', receipts: [{ sender_message_id: 'm', fate: 'prompt_discarded' }] }, null],
    ['its conversation\'s record was read', { kind: 'checking' }, { kind: 'record_read', conversationId: 'c' }, { kind: 'no_answer', neverArrived: true }],
    ['another conversation\'s record was read', { kind: 'checking' }, { kind: 'record_read', conversationId: 'other' }, { kind: 'checking' }],
    ['a failed upload is tried again', { kind: 'refused', reason: 'Upload failed', local: true }, { kind: 'retry', messageId: 'm' }, { kind: 'waiting' }],
    ['a server refusal is not tried again in place', { kind: 'refused', reason: 'No' }, { kind: 'retry', messageId: 'm' }, { kind: 'refused', reason: 'No' }],
    ['the wait for an answer runs out', { kind: 'sending' }, { kind: 'deadline', now: 1 + SEND_DEADLINE_MILLISECONDS }, { kind: 'no_answer' }],
    ['the wait has time left', { kind: 'sending' }, { kind: 'deadline', now: SEND_DEADLINE_MILLISECONDS }, { kind: 'sending' }],
    ['home has no record yet of a request still on its way', { kind: 'sending' }, { kind: 'owner_send', messageId: 'm', outcome: null }, { kind: 'sending' }]
  ])('%s', (_case, start, input, expected) => {
    expect(fateAfter(start, input)).toEqual(expected);
  });
});

describe('the server\'s held and pending lists', () => {
  const view = (messages: SentMessage[], heldPrompts: Partial<HeldPrompt>[], pending: Partial<PendingMessage>[] = [], settledIds: string[] = []) =>
    reduceSentMessages({ messages, settledIds }, { kind: 'view', conversationId: 'c', shownInLenses: () => ['focus', 'team', 'full'],
      held: heldPrompts.map((prompt, index) => ({ held_prompt_id: `h${index}`, sender_label: 'owner', sent_at_unix_milliseconds: 5,
        queue_reason: 'requested', requested_mode: 'queue', text: 'held words', ...prompt }) as HeldPrompt),
      pending: pending.map(prompt => ({ requested_mode: 'steer', sender_label: 'Chief', sender: null, recipient: null,
        sent_at_unix_milliseconds: 5, text: 'pending words', ...prompt }) as PendingMessage) }).messages;

  it('places an own accepted message and another sender\'s message in the queue, in the server\'s order', () => {
    const messages = view([message({ kind: 'accepted' })], [{ sender_message_id: 'm' }, { sender_message_id: 'agent', sender_label: 'chief' }]);
    expect(messages.map(entry => [entry.messageId, entry.fate, !!entry.fromServer])).toEqual([
      ['m', { kind: 'held', heldPromptId: 'h0', position: 1, count: 2, queueReason: 'requested' }, false],
      ['agent', { kind: 'held', heldPromptId: 'h1', position: 2, count: 2, queueReason: 'requested' }, true]
    ]);
    expect(messages.every(belongsInQueueTray)).toBe(true);
  });

  it('says the agent did not confirm a held message the server is unsure of, in the thread', () => {
    const [entry] = view([message({ kind: 'accepted' })], [{ sender_message_id: 'm', delivery_uncertain: true }]);
    expect(entry?.fate).toEqual({ kind: 'uncertain', heldPromptId: 'h0' });
    expect(belongsInQueueTray(entry!)).toBe(false);
    expect(sentMessageNote(entry!)).toBe('The agent did not confirm receipt.');
  });

  it('shows another sender\'s accepted message once, names its pictures, and keeps one without an instant last', () => {
    const own = message({ kind: 'sending' }, { messageId: 'own', sentAtUnixMilliseconds: 9 });
    const messages = view([own], [], [{ sender_message_id: 'steer' },
      { sender_message_id: 'picture', sent_at_unix_milliseconds: null, text: undefined,
        content: [{ piece: 'image', stored_file_id: 'f', media_type: 'image/png' }] }]);
    expect(messages.find(entry => entry.messageId === 'steer')).toMatchObject({ fromServer: true, senderLabel: 'Chief',
      content: [{ piece: 'text', text: 'pending words' }], fate: { kind: 'accepted' } });
    expect(messages.find(entry => entry.messageId === 'picture')).toMatchObject({ content: [], attachmentNames: ['Image message'], sentAtUnixMilliseconds: 9 });
    // Its own pending copy is this tab's message, not a second one.
    expect(view([message({ kind: 'sending' }, { messageId: 'steer' })], [], [{ sender_message_id: 'steer' }]).map(entry => entry.messageId)).toEqual(['steer']);
    // A message whose row is drawn does not come back from a late list.
    expect(view([], [], [{ sender_message_id: 'steer' }], ['steer'])).toEqual([]);
  });

  it('keeps an own message the queue let go as accepted, and drops another sender\'s', () => {
    const before = view([message({ kind: 'accepted' })], [{ sender_message_id: 'm' }, { sender_message_id: 'agent' }]);
    const after = reduceSentMessages({ messages: before, settledIds: [] }, { kind: 'view', conversationId: 'c', held: [], pending: [], shownInLenses: () => ['focus', 'team', 'full'] }).messages;
    expect(after.map(entry => [entry.messageId, entry.fate.kind])).toEqual([['m', 'accepted']]);
  });
});

describe('the wait for an answer', () => {
  it('counts from when the request went out, not from when the message was made', () => {
    const posted = reduceSentMessages({ messages: [message({ kind: 'waiting' }, { sentAtUnixMilliseconds: 1 })], settledIds: [] },
      { kind: 'posting', messageId: 'm', now: 10 * SEND_DEADLINE_MILLISECONDS });
    const later = reduceSentMessages(posted, { kind: 'deadline', now: 10 * SEND_DEADLINE_MILLISECONDS + 1 });
    expect(later.messages[0]?.fate).toEqual({ kind: 'sending' });
  });
});

describe('a server list read before this tab recalled its messages', () => {
  it('gives the place back to the own copy, at the further step', () => {
    const early = reduceSentMessages({ messages: [], settledIds: [] }, { kind: 'view', conversationId: 'c', shownInLenses: () => ['focus', 'team', 'full'], pending: [],
      held: [{ held_prompt_id: 'h', sender_message_id: 'm', sender_label: 'owner', sent_at_unix_milliseconds: 1, queue_reason: 'requested', text: 'words' } as HeldPrompt] });
    const own = message({ kind: 'checking' }, { sentFrom: 'review', restored: true });
    const [merged] = reduceSentMessages(early, { kind: 'recalled', messages: [own] }).messages;
    expect(merged).toMatchObject({ messageId: 'm', sentFrom: 'review', request: own.request, fate: { kind: 'held', heldPromptId: 'h' } });
    expect(merged?.fromServer).toBeUndefined();
  });
});

describe('the rows drawn for a conversation', () => {
  it('lets a message go once its row is drawn, or once delivered with no transcript, and bounds delivered copies', () => {
    const state = { messages: [message({ kind: 'accepted' }), message({ kind: 'delivered' }, { messageId: 'd' }), message({ kind: 'accepted' }, { messageId: 'other', conversationId: 'o' })], settledIds: [] };
    const drawn = reduceSentMessages(state, { kind: 'rows', conversationId: 'c', drawn: new Set(['m']), transcript: true });
    expect(drawn.messages.map(entry => entry.messageId)).toEqual(['d', 'other']);
    expect(drawn.settledIds).toEqual(['m']);
    expect(reduceSentMessages(drawn, { kind: 'rows', conversationId: 'c', drawn: new Set(), transcript: false }).messages.map(entry => entry.messageId)).toEqual(['other']);
    const many = { messages: Array.from({ length: 301 }, (_, index) => message({ kind: 'delivered' }, { messageId: `d${index}`, conversationId: 'o' })), settledIds: [] };
    expect(reduceSentMessages(many, { kind: 'rows', conversationId: 'c', drawn: new Set(), transcript: true }).messages).toHaveLength(300);
  });
});

describe('where and how a message is drawn', () => {
  it('keeps a Queue send behind a running turn in the tray until the agent has it', () => {
    const queued = (fate: SentMessageFate) => message(fate, { queueWhilePending: true });
    expect(belongsInQueueTray(queued({ kind: 'sending' }))).toBe(true);
    expect(belongsInQueueTray(queued({ kind: 'accepted' }))).toBe(true);
    expect(sentMessageNote(queued({ kind: 'accepted' }))).toBe('Accepted for delivery');
    expect(homeHasTheSend(queued({ kind: 'accepted' }))).toBe(true);
    expect(belongsInQueueTray(queued({ kind: 'delivered' }))).toBe(false);
    expect(belongsInQueueTray(message({ kind: 'sending' }))).toBe(false);
    expect(belongsInQueueTray(message(held('h', 1, 1), { mode: 'steer' }))).toBe(false);
  });
});

describe('the ledger', () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    resetSentMessageBytesForTest();
    vi.stubGlobal('window', { sessionStorage: {
      get length() { return stored.size; },
      key: (index: number) => [...stored.keys()][index] ?? null,
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); }
    } });
  });
  afterEach(() => vi.useRealTimers());

  it('saves a message before it goes, and says no answer is coming when the wait runs out', async () => {
    const ledger = new SentMessageLedger('saved-first', null);
    let savedWhenSent: SentMessage[] = [];
    ledger.useTransport(async () => { savedWhenSent = await recallSentMessages('saved-first'); return new Promise(() => undefined); });
    vi.useFakeTimers({ now: 1 });
    expect(await ledger.add(message({ kind: 'waiting' }, { sentAtUnixMilliseconds: 1 }))).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(savedWhenSent.map(entry => [entry.messageId, entry.fate.kind])).toEqual([['m', 'checking']]);
    await vi.advanceTimersByTimeAsync(SEND_DEADLINE_MILLISECONDS - 1);
    expect(ledger.find('m')?.fate.kind).toBe('sending');
    await vi.advanceTimersByTimeAsync(1);
    expect(ledger.find('m')?.fate.kind).toBe('no_answer');
  });

  it('never sends a message whose saved copy was refused', async () => {
    setSentMessageFileStoreForTest({ read: async () => [], write: async () => { throw new Error('quota'); }, remove: async () => undefined });
    try {
      const ledger = new SentMessageLedger('refused-save', null);
      const posted: string[] = [];
      ledger.useTransport(async body => { posted.push(body.sender_message_id!); return { fate: 'accepted', conversation_id: 'c' }; });
      const withFile = message({ kind: 'waiting' }, { content: [{ piece: 'file', data: 'AAAA', media_type: 'text/plain', file_name: 'a.txt' }] });
      expect(await ledger.add(withFile)).toBe('The file could not be saved in this browser. It was returned to the composer.');
      await ledger.pump();
      expect(posted).toEqual([]);
      expect(ledger.messages).toEqual([]);
    } finally {
      setSentMessageFileStoreForTest({ read: async () => [], write: async () => undefined, remove: async () => undefined });
    }
  });

  it('answers a send that goes now with home\'s answer, not before it', async () => {
    const ledger = new SentMessageLedger('goes-now', null);
    let answer!: (value: unknown) => void;
    ledger.useTransport(() => new Promise(resolve => { answer = resolve; }) as never);
    await ledger.add(message({ kind: 'sending' }));
    const fate = ledger.post('m');
    // The ledger's own sending does not take it over while home is still answering.
    await ledger.pump();
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(ledger.find('m')?.fate.kind).toBe('sending');
    answer({ fate: 'refused', refusal_reason: 'conversation_closed', conversation_id: 'c' });
    expect((await fate)?.kind).toBe('refused');
  });

  /** A file of a sent message, and an upload service whose transfers the test answers. */
  function upload(id: number, extra: Partial<PendingAttachment> = {}): PendingAttachment {
    return { id, fileName: `file-${id}.png`, byteCount: 4, mediaType: 'image/png', receivedBytes: 0, phase: 'uploading',
      destination: { kind: 'chief', id: 'chief', expected_conversation_id: 'c' }, file: new File(['abcd'], `file-${id}.png`), ...extra };
  }
  function uploadService(transfer: VideoUploadAdapter['transfer']): VideoUploadAdapter {
    const ready = (upload_id: string): VideoUploadStatus => ({ upload_id, destination: { kind: 'chief', id: 'chief', expected_conversation_id: 'c' },
      filename: 'f', byte_count: 4, received_bytes: 4, state: 'ready', media_type: 'image/png', expires_at: 0, error: null });
    let next = 0;
    return { reserve: vi.fn(async () => ready(`u${++next}`)), transfer: vi.fn(transfer), status: vi.fn(async id => ready(id)), cancel: vi.fn(async () => undefined) };
  }
  function sending(ledger: SentMessageLedger): string[] {
    const posted: string[] = [];
    ledger.useTransport(async body => { posted.push(body.sender_message_id!); return { fate: 'accepted', conversation_id: 'c' }; });
    return posted;
  }

  it('sends every screen\'s messages in one line: a file on its way keeps its place, a paused message steps aside', async () => {
    let finish!: () => void;
    const service = uploadService(async id => { await new Promise<void>(resolve => { finish = resolve; }); return (await service.status(id)); });
    const ledger = new SentMessageLedger('order', null, service);
    const posted = sending(ledger);
    await ledger.add(message({ kind: 'waiting', paused: 'Kept' }, { messageId: 'aside', sentAtUnixMilliseconds: 1 }));
    // Its page went away mid-upload: the ledger starts the file again by itself.
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'file', sentAtUnixMilliseconds: 2, uploads: [upload(1)] }));
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'words', sentAtUnixMilliseconds: 3 }));
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'reply', sentFrom: 'review', sentAtUnixMilliseconds: 4 }));
    await vi.waitFor(() => expect(service.transfer).toHaveBeenCalled());
    expect(posted).toEqual([]);
    expect(ledger.lineIsBusy).toBe(true);
    finish();
    await vi.waitFor(() => expect(posted).toEqual(['file', 'words', 'reply']));
    expect(ledger.find('aside')?.fate.kind).toBe('waiting');
    await ledger.retry('aside');
    await vi.waitFor(() => expect(posted).toEqual(['file', 'words', 'reply', 'aside']));
  });

  it('tries a dropped upload again after each wait, then lets its message step out so the line goes on', async () => {
    vi.useFakeTimers({ now: 1 });
    const service = uploadService(async () => { throw new Error('The file upload was interrupted.'); });
    const ledger = new SentMessageLedger('dropped', null, service);
    const posted = sending(ledger);
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'file', sentAtUnixMilliseconds: 1, uploads: [upload(1)] }));
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'words', sentAtUnixMilliseconds: 2 }));
    for (const wait of [0, ...UPLOAD_RETRY_WAITS_MILLISECONDS]) await vi.advanceTimersByTimeAsync(wait);
    expect(service.transfer).toHaveBeenCalledTimes(1 + UPLOAD_RETRY_WAITS_MILLISECONDS.length);
    await vi.waitFor(() => expect(posted).toEqual(['words']));
    expect(ledger.find('file')?.fate).toEqual({ kind: 'refused', reason: 'The file upload was interrupted.', local: true });
    // Try Again starts the file now, with a fresh set of tries.
    expect(await ledger.retry('file')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.transfer).toHaveBeenCalledTimes(2 + UPLOAD_RETRY_WAITS_MILLISECONDS.length);
    expect(ledger.find('file')?.fate.kind).toBe('waiting');
  });

  it('lets a message whose file bytes are gone step out at once; Try Again leaves it to Edit', async () => {
    const ledger = new SentMessageLedger('gone', null, uploadService(async () => { throw new Error('unused'); }));
    const posted = sending(ledger);
    await ledger.apply({ kind: 'recalled', messages: [
      message({ kind: 'waiting' }, { messageId: 'file', sentAtUnixMilliseconds: 1, restored: true, uploads: [upload(1, { phase: 'interrupted', file: undefined })] }),
      message({ kind: 'waiting' }, { messageId: 'words', sentAtUnixMilliseconds: 2, restored: true })] });
    await vi.waitFor(() => expect(posted).toEqual(['words']));
    expect(ledger.find('file')?.fate).toEqual({ kind: 'refused', reason: FILE_GONE_NOTE, local: true });
    expect(await ledger.retry('file')).toBe(false);
    await ledger.discard('file');
    expect(ledger.messages.map(entry => entry.messageId)).toEqual(['words']);
  });

  it('brings a send back after a reload as checking, and an unsent message takes its place in the line again', async () => {
    await saveSentMessages('reload', [
      message({ kind: 'sending' }, { messageId: 'in-flight' }),
      message({ kind: 'waiting' }, { messageId: 'unsent' }),
      message({ kind: 'waiting' }, { messageId: 'reply', sentFrom: 'review' })
    ]);
    const recalled = await recallSentMessages('reload');
    expect(recalled.map(entry => [entry.messageId, entry.fate, entry.restored])).toEqual([
      ['in-flight', { kind: 'checking' }, true],
      ['unsent', { kind: 'waiting' }, true],
      ['reply', { kind: 'waiting' }, true]
    ]);
  });

  it('reads what the build before the ledger saved, once', async () => {
    stored.set('panels.conversation.outgoing.c', JSON.stringify([{ messageId: 'old', content: [{ piece: 'text', text: 'held words' }],
      senderLabel: 'owner', mode: 'queue', sentAtUnixMilliseconds: 4, knownFate: 'waiting_for_the_agent' }]));
    stored.set('panels:composer-local-sends:owner:chief', JSON.stringify([{ context: { messageId: 'queued', expectedConversationId: 'c' },
      attempt: { content: [{ piece: 'text', text: 'queued words' }], carriedRunValues: { model: null, reasoningEffort: null },
        draftBeforeSend: { text: 'queued words', pendingImages: [], pendingFiles: [], pickedModel: null, pickedReasoningEffort: null, compositionRevision: 1 },
        draftAfterSend: { text: '', pendingImages: [], pendingFiles: [], pickedModel: null, pickedReasoningEffort: null, compositionRevision: 2 } },
      mode: 'queue', phase: 'waiting', sentAtUnixMilliseconds: 5 }]));
    const ledger = new SentMessageLedger('owner:chief', null);
    await ledger.importLegacy({ conversationKeys: [{ key: 'c', conversationId: 'c' }], composerKey: 'owner:chief' });
    expect(ledger.messages.map(entry => [entry.messageId, entry.conversationId, entry.fate])).toEqual([
      ['old', 'c', { kind: 'held', heldPromptId: null, position: 0, count: 0, queueReason: null }],
      ['queued', 'c', { kind: 'waiting', paused: 'This message was kept in the browser. Try again or edit it before sending.' }]
    ]);
    expect(stored.has('panels.conversation.outgoing.c')).toBe(false);
    expect(stored.has('panels:composer-local-sends:owner:chief')).toBe(false);
    expect((await recallSentMessages('owner:chief')).map(entry => entry.messageId)).toEqual(['old', 'queued']);
  });
});
