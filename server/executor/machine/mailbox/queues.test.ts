/** Risk: the machine dispatches a preview request but journals a result without its answer, so
 * the home reports "did not answer" while every other preview check passes. The connected
 * preview test stands in for this queue, so only this seam proves the branch and its encoding. */
import { expect, test, vi } from 'vitest';
import { decode_json } from '../../protocol.ts';
import type { QueueDependencies } from './contracts.ts';
import { MachineCommandQueues } from './queues.ts';

test('a preview request journals the machine answer as its command result', async () => {
  const request = { ticket_id: 't_preview', generation: 'a'.repeat(32), port: 5173 };
  const register = vi.fn(async () => ({ error: 'Listener ownership is missing or shared.' }));
  const finish = vi.fn(async () => {});
  const queues = new MachineCommandQueues({
    runner: { admission_stopped: false },
    catalog: {},
    previews: { register },
    journal: { finish, finish_stream: finish, assert_healthy: vi.fn() },
    result_finished: vi.fn(),
    on_failure: vi.fn(),
  } as unknown as QueueDependencies);
  queues.submit({
    command_sequence: 1,
    command_id: 'preview',
    created_at_vps_ms: 1,
    child_command: null,
    model_list_request: null,
    preview_request: request,
  });
  await vi.waitFor(() => expect(finish).toHaveBeenCalledOnce());
  expect(register).toHaveBeenCalledExactlyOnceWith(request);
  const [command_id, bytes] = finish.mock.calls[0] as unknown as [string, Buffer];
  expect(command_id).toBe('preview');
  expect(decode_json(bytes, 'CommandResult').preview_result).toEqual({
    error: 'Listener ownership is missing or shared.',
  });
  await queues.stop({ deadline: performance.now() / 1000 + 1 });
});
