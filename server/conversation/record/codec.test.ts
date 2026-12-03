import { expect, it } from 'vitest';
import { conversation_event_payload_from_canonical_json } from './codec.ts';

it('reads a prompt to or from a retired goal back with no goal principal', () => {
  // Stored history keeps goal principals. Rejecting them stopped the server at startup.
  const stored = (sender: object, recipient: object) =>
    JSON.stringify({
      mode: 'queue',
      recipient,
      sender,
      sender_label: 'Ship Wren',
      sender_message_id: 'm1',
      sent_at_unix_milliseconds: 1,
      text: 'hello',
    });
  const to_goal = conversation_event_payload_from_canonical_json(
    'prompt',
    stored({ kind: 'owner', id: 'owner' }, { kind: 'goal', id: 'goal_a' }),
  ) as unknown as Record<string, unknown>;
  expect(to_goal.recipient).toBeNull();
  expect(to_goal.sender).toEqual({ kind: 'owner', id: 'owner' });
  const from_goal = conversation_event_payload_from_canonical_json(
    'prompt',
    stored({ kind: 'goal', id: 'goal_a' }, { kind: 'chief', id: 'chief' }),
  ) as unknown as Record<string, unknown>;
  expect(from_goal.sender).toBeNull();
  expect(from_goal.sender_label).toBe('Ship Wren');
});
