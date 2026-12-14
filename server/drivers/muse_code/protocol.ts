import { Connection } from '@muse-code/sdk';
import type { OwnedProcess } from '../../lifecycle/owned_processes.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import { CONTROL_REQUEST_TIMEOUT_SECONDS } from '../acp/configuration.ts';

export async function control<T>(operation: Promise<T>, signal?: AbortSignal) {
  const result = await observe_promise(operation, signal ?? CONTROL_REQUEST_TIMEOUT_SECONDS * 1000);
  if (!result.completed) throw new Error('Muse Code did not respond.');
  return result.value;
}

// Panels owns the supervised process. Meta's SDK owns framing and command IDs.
export async function connect(owned: OwnedProcess, signal?: AbortSignal) {
  const { stdin, stdout, stderr } = owned.child;
  stderr.resume();
  const rpc = new Connection({
    incoming: stdout.setEncoding('utf8'),
    write: (chunk) =>
      new Promise<void>((resolve, reject) =>
        stdin.write(chunk, (error) => (error ? reject(error) : resolve())),
      ),
  });
  void owned.output_failed.then(() => rpc.close());
  rpc.onProtocolError(() => {
    void rpc.close();
  });
  const info = await control(
    rpc.request('initialize', {
      clientInfo: { name: 'panels', title: 'Panels', version: '1' },
      capabilities: { requestedCapabilities: [] },
    }),
    signal,
  );
  if (info.schema.version !== 1)
    throw new Error('Unsupported Muse session protocol. Check the installed Muse Code version.');
  rpc.notify('initialized');
  return rpc;
}
