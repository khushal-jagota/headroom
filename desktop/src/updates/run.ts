import { setTimeout as wait } from 'node:timers/promises';
import type { MachineUpdateState, UpdateAttemptView } from '../../../server/environments/updates/view_contracts';
import { UpdateConnectionError, type DesktopServerStatus, type DesktopUpdateRun,
  type DesktopUpdateServer, type DesktopUpdateView, type MacUpdateOffer } from './contracts';
import { serverUpdateNotice } from './logic';
import { RUN_POLL_MS } from './configuration';

const macCheckError = 'The Mac app could not check for updates.';

type Step = Extract<DesktopUpdateView, { phase: 'running' | 'late' }>['step'];

export function desktopUpdateRun({
  server, checkMac, installMac, changed,
  delay = (signal: AbortSignal) => wait(RUN_POLL_MS, undefined, { signal }),
}: {
  server: () => DesktopUpdateServer | null;
  checkMac: () => Promise<boolean>;
  installMac: (requiredBridge?: number) => Promise<boolean>;
  changed: () => void;
  delay?: (signal: AbortSignal) => Promise<void>;
}): DesktopUpdateRun {
  let view: DesktopUpdateView = { phase: 'unavailable', status: null };
  let status: DesktopServerStatus | null = null;
  let mac: MacUpdateOffer = 'current';
  let offerRequest = 0;
  let serverForRun: DesktopUpdateServer | null = null;
  let selected: DesktopServerStatus | null = null;
  let attempt: UpdateAttemptView | null = null;
  let machines: MachineUpdateState[] = [];
  let retryAfter: 'server' | 'machines' | null = null;
  let operation = new AbortController();
  let active = false;

  function show(next: DesktopUpdateView): void {
    view = next;
  }
  function progress(step: Step, late = false): void {
    show({ phase: late ? 'late' : 'running', step, status });
  }
  function macCheckFailed(): void {
    show({ phase: 'failed', status, restored: false, detail: macCheckError, retry: true, mac: true });
  }

  async function reachableStatus(api: DesktopUpdateServer, signal: AbortSignal): Promise<DesktopServerStatus> {
    for (;;) {
      signal.throwIfAborted();
      try {
        return await api.status(signal);
      } catch (error) {
        if (!(error instanceof UpdateConnectionError)) throw error;
        const deadline = Date.parse(attempt?.deadline_at ?? '');
        progress('server', Number.isFinite(deadline) && Date.now() >= deadline);
        await delay(signal);
      }
    }
  }

  async function acceptAttempt(api: DesktopUpdateServer, offer: DesktopServerStatus, signal: AbortSignal) {
    const previous = attempt;
    try {
      return previous ? await api.retry(previous, signal) : await api.install(offer, signal);
    } catch (error) {
      // The server can disappear after it accepted the press but before its reply arrives.
      if (error instanceof UpdateConnectionError) {
        const receipt = (await reachableStatus(api, signal)).attempt;
        if (receipt && receipt.attempt_id !== (previous ?? offer.attempt)?.attempt_id &&
          receipt.to_sha === offer.available?.app_sha) return receipt;
      }
      throw error;
    }
  }

  async function followServer(api: DesktopUpdateServer, signal: AbortSignal): Promise<void> {
    for (;;) {
      const current = await reachableStatus(api, signal);
      status = current;
      const receipt = current.attempt;
      if (!receipt || receipt.attempt_id !== attempt?.attempt_id || receipt.to_sha !== selected?.available?.app_sha)
        throw new Error('The server reported a different update attempt.');
      attempt = receipt;
      if (receipt.state === 'failed') {
        if (current.allowed_actions.includes('retry') && current.writes_admitted) retryAfter = 'server';
        throw new Error(receipt.detail || 'The server update failed.');
      }
      if (receipt.state === 'done' && current.writes_admitted && current.app_sha === receipt.to_sha) {
        const targets = new Map(current.machines.filter(machine => machine.attempt_id === receipt.attempt_id)
          .map(machine => [machine.machine_id, machine]));
        const rows = machines.map(machine => targets.get(machine.machine_id));
        const failed = rows.filter(row => row?.state === 'failed' || row?.state === 'unavailable');
        if (failed.length) {
          if (failed.every(row => row?.can_retry)) retryAfter = 'machines';
          throw new Error(failed.map(row => `${row!.name}: ${row!.detail || 'The machine update failed.'}`).join('\n'));
        }
        if (rows.every((row, index) => row?.state === 'current' &&
          (!machines[index]!.target_build_id || row.build_id === machines[index]!.target_build_id))) return;
        progress('machines');
      } else {
        progress('server');
      }
      await delay(signal);
    }
  }

  function begin(retrying: boolean): void {
    const previous = retryAfter;
    retryAfter = null;
    const signal = operation.signal;
    progress(serverForRun ? 'server' : 'mac');
    void (async () => {
      try {
        const api = serverForRun;
        if (api && selected) {
          if (!attempt || previous === 'server') attempt = await acceptAttempt(api, selected, signal);
          else if (retrying && previous === 'machines') {
            const latest = await api.status(signal);
            const failed = latest.machines.filter(row => row.attempt_id === attempt?.attempt_id &&
              machines.some(machine => machine.machine_id === row.machine_id) &&
              row.can_retry && (row.state === 'failed' || row.state === 'unavailable'));
            await Promise.all(failed.map(machine => api.retryMachine(machine, signal)));
          }
          await followServer(api, signal);
          signal.throwIfAborted();
          serverForRun = null;
        }
        signal.throwIfAborted();
        if (mac === 'check_failed' && !retrying) {
          macCheckFailed();
          return;
        }
        if (mac !== 'current') {
          progress('mac');
          const restarting = await installMac(selected?.available?.compatibility?.desktop_shell.minimum_bridge_version);
          if (signal.aborted || restarting) return;
        }
        show({ phase: 'done', status });
      } catch (error) {
        if (signal.aborted) return;
        const restored = attempt?.state === 'failed' && status?.card?.experience?.failure?.previous_version_available === true;
        show({
          phase: 'failed', status, restored, mac: !serverForRun,
          detail: error instanceof Error ? error.message : 'Panels could not complete the update.',
          retry: attempt?.state !== 'failed' || retryAfter !== null,
        });
      }
    })();
  }

  function stop(): void {
    operation.abort();
    operation = new AbortController();
    active = false;
    serverForRun = null;
    status = selected = attempt = null;
    mac = 'current';
    machines = [];
    retryAfter = null;
    show({ phase: 'unavailable', status: null });
    changed();
  }

  return {
    view: () => view,
    loadOffer: async () => {
      if (active) return;
      const request = ++offerRequest;
      const signal = operation.signal;
      const api = server();
      const [serverCheck, macCheck] = await Promise.allSettled([api?.status(signal) ?? null, checkMac()]);
      if (signal.aborted || active || request !== offerRequest) return;
      status = serverCheck.status === 'fulfilled' ? serverCheck.value : null;
      mac = macCheck.status === 'rejected' ? 'check_failed' : macCheck.value ? 'available' : 'current';
      const withServer = !!status?.available && status.allowed_actions.includes('update');
      serverForRun = withServer ? api : null;
      selected = withServer ? status : null;
      const warning = [
        api && !withServer ? serverUpdateNotice(serverCheck) : null,
        mac === 'check_failed' ? macCheckError : null,
      ].filter(Boolean).join(' ');
      if (withServer || mac === 'available') show({ phase: 'offer', status, withServer, mac, warning: warning || null });
      else if (warning) show({ phase: 'check_issue', status, detail: warning, retry: mac === 'check_failed' });
      else show({ phase: 'unavailable', status: null });
    },
    confirm: () => {
      if (view.phase !== 'offer' || active) return;
      machines = selected?.available_machines?.filter(machine => machine.changed && machine.state !== 'unavailable') ?? [];
      active = true;
      changed();
      begin(false);
    },
    retry: () => {
      if ((view.phase !== 'failed' && view.phase !== 'check_issue') || !view.retry) return;
      if (!active) {
        active = true;
        changed();
      }
      begin(true);
    },
    dismiss: () => {
      if (view.phase === 'running' || view.phase === 'late') return false;
      stop();
      return true;
    },
    current: () => active,
    stop,
  };
}
