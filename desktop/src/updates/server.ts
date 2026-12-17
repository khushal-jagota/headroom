import { net } from 'electron';
import { desktopIdentityHeaders } from '../client_identity';
import { UpdateConnectionError, type DesktopUpdateServer, type DesktopServerStatus } from './contracts';

// The native run uses the same owner endpoints and targets as the browser.
export function desktopUpdateServer(address: string): DesktopUpdateServer {
  async function request(path: string, signal: AbortSignal, method = 'GET', body?: object, sha?: string) {
    let response: Response;
    try {
      // Isolate the install POST from Chromium's connection retries. Other
      // requests keep Electron's system proxy and certificate settings.
      const send = path === '/install' ? fetch : net.fetch.bind(net);
      response = await send(`${address}/api/updates${path}`, {
        method,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
        headers: {
          ...desktopIdentityHeaders(),
          ...(sha ? { 'X-Panels-App-SHA': sha } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      // A connection can close after the headers but before the receipt arrives.
      if (response.ok) return await response.json();
    } catch (cause) {
      throw new UpdateConnectionError('Panels cannot reach its server.', { cause });
    }
    if (response.status === 502 || response.status === 503 || response.status === 504)
      throw new UpdateConnectionError('Panels cannot reach its server.');
    const refusal = await response.json().catch(() => null);
    throw new Error(refusal?.detail ?? refusal?.error?.message ?? `The server refused the update (${response.status}).`);
  }
  return {
    status: (signal) => request('', signal) as Promise<DesktopServerStatus>,
    install: async (status, signal) =>
      (await request('/install', signal, 'POST', { app_sha: status.available!.app_sha }, status.app_sha)).attempt,
    retry: async (attempt, signal) =>
      (await request(`/attempts/${encodeURIComponent(attempt.attempt_id)}/retry`, signal, 'POST', undefined, attempt.from_sha)).attempt,
    retryMachine: async (machine, signal) => {
      await request(`/attempts/${encodeURIComponent(machine.attempt_id!)}/machines/${encodeURIComponent(machine.machine_id)}/retry`, signal, 'POST');
    },
  };
}
