/** Observe a real private executor without changing its preview behavior. */
import assert from 'node:assert/strict';
import type { Socket } from 'node:net';
import { run } from '../cli/main.ts';
import { MachineHttpClient } from '../executor/machine/transport/http.ts';
const [id, origin, revision] = process.argv.slice(2);
assert.ok(process.env.PLAN_EXECUTOR_ROOT?.includes('preview-'));
const previewChannel = MachineHttpClient.prototype.preview_channel;
MachineHttpClient.prototype.preview_channel = async function (generation, port) {
  const started = Date.now();
  const socket = await previewChannel.call(this, generation, port);
  // The ws library keeps the upgraded transport on a private field.
  const transport = (socket as unknown as { _socket: Socket })._socket;
  const idleTimer = this.sessions['session']('reads').idle.get(transport);
  console.info(
    'SOAK_RELAY_UPGRADE',
    JSON.stringify({ generation, idleTimerArmed: idleTimer !== undefined }),
  );
  if (process.env.PREVIEW_SOAK_CONTROL === 'disarm' && idleTimer !== undefined) {
    // Control only: what the fix must guarantee, that an upgraded socket leaves the pool's idle timers.
    clearTimeout(idleTimer);
    this.sessions['session']('reads').idle.delete(transport);
    console.info('SOAK_CONTROL_DISARMED', JSON.stringify({ generation }));
  }
  const destroy = transport.destroy.bind(transport);
  transport.destroy = (...args: Parameters<Socket['destroy']>) => {
    const stack = new Error().stack!;
    if (stack.includes('Timeout._onTimeout') && stack.includes('/sessions.ts:'))
      console.info(
        'SOAK_HTTP_IDLE_DESTROY',
        JSON.stringify({ generation, elapsedMs: Date.now() - started }),
      );
    return destroy(...args);
  };
  socket.once('close', (code, reason) =>
    console.info(
      'SOAK_RELAY_CLOSE',
      JSON.stringify({
        generation,
        code,
        reason: reason.toString(),
        elapsedMs: Date.now() - started,
      }),
    ),
  );
  return socket;
};
const result = await run([
  'executor',
  'run',
  '--executor-id',
  id!,
  '--panels-server-url',
  origin!,
  '--application-revision',
  revision!,
]);
if (result.stderr) process.stderr.write(result.stderr);
process.exitCode = result.exit_code;
