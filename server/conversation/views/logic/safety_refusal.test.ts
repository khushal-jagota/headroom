import { encode_safety_refusal } from '../../safety_refusal.ts';
import { expect, it } from 'vitest';
import { CommandReplyReported } from '../../backends/contracts.ts';
import { interpret_backend_event } from '../../logic/backend_events.ts';
import {
  conversation_event_payload_from_canonical_json,
  conversation_event_payload_to_canonical_json,
} from '../../record/codec.ts';
import { event_effect } from './effects.ts';
import { row_body } from './bodies.ts';

it('records and restores a refusal as a full-only row', () => {
  const event = new CommandReplyReported({
    reply_text: encode_safety_refusal({
      tool_call_id: 'tool-1',
      tool_name: 'Bash',
      reason: 'Blocked by classifier',
    }),
  });
  const payload = interpret_backend_event(null, event, null, []).payloads[0]!;
  const restored = conversation_event_payload_from_canonical_json(
    payload.kind,
    conversation_event_payload_to_canonical_json(payload),
  );
  expect(event_effect(restored)).toMatchObject({
    row_kind: 'safety_check_refused',
    focus_visible: false,
  });
  expect(row_body(restored, { created_at: 1 })).toEqual({
    kind: 'safety_check_refused',
    tool_call_id: 'tool-1',
    tool_name: 'Bash',
    reason: 'Blocked by classifier',
  });
});
