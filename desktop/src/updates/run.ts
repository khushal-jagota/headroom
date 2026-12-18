import { setTimeout as wait } from 'node:timers/promises';
import type { UpdateAttemptView } from '../../../server/environments/updates/view_contracts';
import { UpdateConnectionError, type Adoption, type ConfirmedUpdate, type DesktopServerStatus, type DesktopUpdateRun, type DesktopUpdateResult,
  type DesktopUpdateServer, type DesktopUpdateView, type ShellUpdates, type UpdateStore } from './contracts';
import { installedAtLeast, serverUpdateNotice } from './logic';
import { CONFIRMATION_MAX_AGE_MS, RUN_POLL_MS, UPDATE_WAIT_MS } from './configuration';

const macCheckError = 'The Mac app could not check for updates.';
type Target = NonNullable<ConfirmedUpdate['server']>;
type Retry = ConfirmedUpdate['retryStep'];

export function desktopUpdateRun({
  address, store, server, checkMac, installMac, changed,
  delay = (signal: AbortSignal) => wait(RUN_POLL_MS, undefined, { signal }),
}: {
  address: () => string | null;
  store: UpdateStore;
  server: () => DesktopUpdateServer | null;
  checkMac: () => Promise<boolean>;
  installMac: ShellUpdates['installForUpdate'];
  changed: () => void;
  delay?: (signal: AbortSignal) => Promise<void>;
}): DesktopUpdateRun {
  let view: DesktopUpdateView = { phase: 'unavailable', status: null };
  let status: DesktopServerStatus | null = null;
  let run: ConfirmedUpdate | null = null;
  let result: { address: string | null; value: DesktopUpdateResult } | null = null;
  let offerRequest = 0;
  let serverAnswers = false;
  let adopting = false;
  let operation = new AbortController();

  // A failed write only risks a second adoption, which starts no second server install.
  function markHandled(at: string | null, attemptId: string): void {
    if (!at) return;
    try { store.markHandled(at, attemptId); }
    catch (error) { console.warn('Could not record the handled update', error); }
  }

  function show(next: DesktopUpdateView): void {
    view = next;
  }

  function progress(record: ConfirmedUpdate): void {
    if (record.failure) {
      show({ ...record.failure, status });
    } else {
      show({ phase: 'running', step: record.step, status, startedAt: record.savedAt, serverAnswers });
    }
  }

  function clear(record: ConfirmedUpdate, completed = false): void {
    const attemptId = record.server?.receipt;
    if (attemptId) markHandled(record.address, attemptId);
    result = attemptId ? {
      address: record.address,
      value: { attemptId, completedAt: completed ? Date.now() : null },
    } : null;
    // An undeletable file must not prevent startup or trap the user on the cover.
    try { store.clear(record.address); }
    catch (error) { console.warn('Could not clear the saved update', error); }
  }

  function finish(record: ConfirmedUpdate, completed = false): void {
    clear(record, completed);
    run = null;
    show({ phase: 'done', status });
    changed();
  }

  function fail(record: ConfirmedUpdate, detail: string, retryStep: Retry): void {
    record.retryStep = retryStep;
    record.failure = {
      phase: 'failed', detail, retry: retryStep !== null, mac: record.step === 'mac',
      restored: status?.attempt?.state === 'failed' && status.card?.experience?.failure?.previous_version_available === true,
    };
    progress(record);
    try { store.save(record); }
    catch (error) { console.warn('Could not save update failure', error); }
  }

  function restore(installedVersion: string): void {
    const record = store.load(address());
    if (!record) return;
    const age = Date.now() - record.savedAt;
    const expired = age < 0 || age >= CONFIRMATION_MAX_AGE_MS ||
      Date.parse(record.server?.expiresAt ?? record.server?.deadline ?? '') <= Date.now();
    const installed = !!record.macTarget && installedAtLeast(installedVersion, record.macTarget);
    if (expired || installed) {
      clear(record, installed && !expired);
      return;
    }
    run = record;
    serverAnswers = false;
    if (record.macTarget && !record.failure) {
      fail(record, `The Mac app restarted at ${installedVersion} instead of ${record.macTarget}.`, 'mac');
    } else progress(record);
  }

  async function reachableStatus(api: DesktopUpdateServer, target: Target, signal: AbortSignal): Promise<DesktopServerStatus> {
    const deadline = Date.parse(target.deadline ?? '');
    const timeout = Date.now() + UPDATE_WAIT_MS;
    for (;;) {
      signal.throwIfAborted();
      try {
        const current = await api.status(signal);
        signal.throwIfAborted();
        serverAnswers = true;
        return current;
      } catch (error) {
        if (!(error instanceof UpdateConnectionError) || Date.now() >= timeout) throw error;
        serverAnswers = false;
        if (view.phase === 'running' || view.phase === 'late')
          show({ ...view, phase: Date.now() >= deadline ? 'late' : view.phase, serverAnswers });
        await delay(signal);
      }
    }
  }

  function accept(record: ConfirmedUpdate, target: Target, receipt: UpdateAttemptView | null): UpdateAttemptView {
    if (!receipt || receipt.from_sha !== target.from || receipt.to_sha !== target.to ||
      (target.receipt ? receipt.attempt_id !== target.receipt : receipt.attempt_id === target.priorAttempt))
      throw new Error('The server reported a different update attempt.');
    if (target.receipt !== receipt.attempt_id || target.deadline !== receipt.deadline_at) {
      if (record.retryStep === 'server') record.retryStep = null;
      target.receipt = receipt.attempt_id;
      target.deadline = receipt.deadline_at;
      store.save(record);
      markHandled(record.address, receipt.attempt_id);
    }
    return receipt;
  }

  // Only a press or an explicit retry sends a request. A missing reply and a
  // relaunch both recover the receipt from status, including its source build.
  async function requestAttempt(record: ConfirmedUpdate, target: Target, request: () => Promise<UpdateAttemptView>, signal: AbortSignal) {
    try {
      const receipt = await request();
      signal.throwIfAborted();
      accept(record, target, receipt);
    } catch (error) {
      if (!(error instanceof UpdateConnectionError)) throw error;
    }
  }

  async function followServer(record: ConfirmedUpdate, target: Target, api: DesktopUpdateServer,
    retry: Retry, signal: AbortSignal): Promise<boolean> {
    let stepTimeout = Date.now() + UPDATE_WAIT_MS;
    for (;;) {
      const current = await reachableStatus(api, target, signal);
      signal.throwIfAborted();
      status = current;
      if (current.app_sha !== target.from && current.app_sha !== target.to) {
        finish(record);
        return false;
      }
      if (record.failure) return false;
      const missingReceipt = !target.receipt;
      const prior = current.attempt;
      // A confirmed retry can stop before its POST. Only the exact failed
      // attempt can consume that retry. A replacement receipt needs no POST.
      if (missingReceipt && record.retryStep === 'server' && prior?.state === 'failed' &&
        prior.attempt_id === target.priorAttempt && prior.from_sha === target.from && prior.to_sha === target.to) {
        const allowed = current.allowed_actions.includes('retry') && current.writes_admitted;
        if (retry !== 'server' || !allowed) {
          fail(record, prior.detail || 'The server update failed.', allowed ? 'server' : null);
          return false;
        }
        retry = null;
        await requestAttempt(record, target, () => api.retry(prior, signal), signal);
        continue;
      }
      const receipt = accept(record, target, prior);
      if (missingReceipt && Date.parse(receipt.deadline_at ?? '') <= Date.now()) {
        finish(record);
        return false;
      }
      if (record.step === 'mac' && current.app_sha === target.to && receipt.state === 'done') return true;
      if (receipt.state === 'failed') {
        const canRetry = current.allowed_actions.includes('retry') && current.writes_admitted;
        fail(record, receipt.detail || 'The server update failed.', canRetry ? 'server' : null);
        return false;
      }
      const complete = receipt.state === 'done' && current.writes_admitted && current.app_sha === target.to;
      const step = complete ? 'machines' : 'server';
      if (record.step !== step) {
        stepTimeout = Date.now() + UPDATE_WAIT_MS;
        record.step = step;
        store.save(record);
      }
      progress(record);
      if (complete) {
        const rows = target.machines.map(machine => current.machines.find(row =>
          row.attempt_id === receipt.attempt_id && row.machine_id === machine.machine_id));
        const failed = rows.filter(row => row?.state === 'failed' || row?.state === 'unavailable');
        if (failed.length) {
          const canRetry = failed.every(row => row?.can_retry);
          if (retry === 'machines' && canRetry) {
            await Promise.all(failed.map(row => api.retryMachine(row!, signal)));
            retry = null;
            continue;
          }
          fail(record, failed.map(row => `${row!.name}: ${row!.detail || 'The machine update failed.'}`).join('\n'),
            canRetry ? 'machines' : null);
          return false;
        }
        if (rows.every((row, index) => row?.state === 'current' &&
          (!target.machines[index]!.target_build_id || row.build_id === target.machines[index]!.target_build_id))) return true;
      }
      // A reachable server can keep reporting an offline machine indefinitely.
      const until = complete ? stepTimeout : Date.parse(target.deadline ?? '') || stepTimeout;
      if (Date.now() >= until) throw new Error(complete
        ? 'The selected machines have not finished the update.' : 'The server has not finished the update.');
      await delay(signal);
    }
  }

  async function begin(record: ConfirmedUpdate, action: 'confirm' | 'resume' | 'retry'): Promise<void> {
    const signal = operation.signal;
    const target = record.server;
    const retry = record.retryStep;
    try {
      if (action !== 'resume') {
        record.failure = null;
        if (retry === 'server' && target?.receipt) {
          target.priorAttempt = target.receipt;
          target.receipt = target.deadline = null;
        }
        if (retry !== 'server') record.retryStep = null;
        record.savedAt = Date.now();
        store.save(record);
      }
      progress(record);
      if (target && (record.step !== 'mac' || action === 'resume')) {
        const api = server()!;
        if (action === 'confirm') {
          const offer = status!;
          await requestAttempt(record, target, () => api.install(offer, signal), signal);
        }
        if (!await followServer(record, target, api, retry, signal)) return;
        signal.throwIfAborted();
      }
      if (record.failure) return;
      if (record.step !== 'mac') {
        record.step = 'mac';
        store.save(record);
        progress(record);
      }
      // installForUpdate always refreshes the feed, even after an empty or failed offer.
      const restarting = await installMac(target?.minimumBridge, version => {
        signal.throwIfAborted();
        record.macTarget = version;
        store.save(record);
      });
      if (signal.aborted || restarting) return;
      if (record.macTarget) throw new Error(`The Mac update to ${record.macTarget} is still unavailable.`);
      finish(record, true);
    } catch (error) {
      if (signal.aborted || record.failure) return;
      fail(record, error instanceof Error ? error.message : 'Panels could not complete the update.',
        record.step === 'mac' ? 'mac' : record.retryStep === 'server' ? 'server' : 'status');
    }
  }

  /**
   * A confirmation on the iPhone, in a browser or in this app covers this Mac app too. The server
   * records it on the attempt. The Mac app runs each one once per server, with the receipt it
   * already has, so it sends no install request and needs no second press. It waits until the
   * server and the selected machines finish, and it shows nothing unless a Mac release waits.
   * Until then the screens show the server update, as in a browser.
   */
  async function adopt(current: DesktopServerStatus, protect: () => Promise<boolean>): Promise<Adoption> {
    const at = address();
    const attempt = current.attempt;
    const confirmation = attempt?.confirmation;
    if (!at || adopting || !attempt || confirmation?.mac !== true) return 'ignored';
    // An expired or failed attempt starts nothing. A retry is a new attempt with its own confirmation.
    if (!(Date.parse(confirmation.expires_at) > Date.now()) || attempt.state === 'failed') return 'ignored';
    // A server that runs another build moved on to another update.
    if (current.app_sha !== attempt.to_sha || store.handled(at) === attempt.attempt_id) return 'ignored';
    // The Mac part starts after the server admits writes and each selected machine reached its build.
    const finished = attempt.state === 'done' && current.writes_admitted && confirmation.machines.every(target =>
      current.machines.some(row => row.attempt_id === attempt.attempt_id && row.machine_id === target.machine_id &&
        row.state === 'current' && (!target.target_build_id || row.build_id === target.target_build_id)));
    if (!finished) return 'ignored';
    // A run in progress owns the update. Only a failed run gives way to a newer confirmation.
    if (run && (!run.failure || run.server?.receipt === attempt.attempt_id)) return 'ignored';
    adopting = true;
    try {
      // A Mac app with no newer release has nothing to restart for, so it shows nothing.
      // A failed check still adopts, so the run names the failure and offers its retry.
      if (await checkMac().catch(() => true) === false) {
        markHandled(at, attempt.attempt_id);
        return 'ignored';
      }
      if (!await protect()) return 'unprotected';
      if (address() !== at || (run && !run.failure)) return 'ignored';
      if (run) clear(run);
      operation.abort();
      operation = new AbortController();
      status = current;
      serverAnswers = true;
      run = {
        version: 1, savedAt: Date.now(), address: at, retryStep: null, step: 'server', macTarget: null, failure: null,
        server: {
          from: attempt.from_sha, to: attempt.to_sha, priorAttempt: null,
          receipt: attempt.attempt_id, deadline: attempt.deadline_at, expiresAt: confirmation.expires_at,
          machines: confirmation.machines.map(({ machine_id, target_build_id }) => ({ machine_id, target_build_id })),
          ...(confirmation.minimum_bridge_version === null ? {} : { minimumBridge: confirmation.minimum_bridge_version }),
        },
      };
      markHandled(at, attempt.attempt_id);
      try { store.save(run); }
      catch (error) { console.warn('Could not save the adopted update', error); }
      changed();
      void begin(run, 'resume');
      return 'adopted';
    } finally { adopting = false; }
  }

  function stop(): void {
    operation.abort();
    operation = new AbortController();
    run = status = null;
    show({ phase: 'unavailable', status: null });
    changed();
  }

  return {
    restore,
    result: () => result?.address === address() ? result.value : null,
    resume: () => { if (run) void begin(run, 'resume'); },
    view: () => view,
    adopt,
    loadOffer: async () => {
      if (run) return;
      const request = ++offerRequest;
      const signal = operation.signal;
      const api = server();
      const [serverCheck, macCheck] = await Promise.allSettled([api?.status(signal) ?? null, checkMac()]);
      if (signal.aborted || run || request !== offerRequest) return;
      status = serverCheck.status === 'fulfilled' ? serverCheck.value : null;
      const mac = macCheck.status === 'rejected' ? 'check_failed' : macCheck.value ? 'available' : 'current';
      const offered = !!status?.available && status.allowed_actions.includes('update');
      // Try again on the sidebar card opens this page too. It retries the failed server update.
      const serverRetry = !offered && status?.attempt?.state === 'failed' &&
        status.allowed_actions.includes('retry') && status.writes_admitted;
      const withServer = offered || serverRetry;
      const warning = [
        api && !withServer ? serverUpdateNotice(serverCheck) : null,
        mac === 'check_failed' ? macCheckError : null,
      ].filter(Boolean).join(' ');
      if (withServer || mac === 'available') show({ phase: 'offer', status, withServer, mac, warning: warning || null, serverRetry });
      else if (warning) show({ phase: 'check_issue', status, detail: warning, retry: mac === 'check_failed' });
      else show({ phase: 'unavailable', status: null });
    },
    confirm: () => {
      if (view.phase !== 'offer' || run) return;
      // The offer is a fresh answer from the server.
      serverAnswers = true;
      const selected = view.withServer ? view.status : null;
      const failed = view.serverRetry ? selected?.attempt ?? null : null;
      if (failed) {
        // The failed attempt is the one to retry. followServer sends the retry for exactly it.
        run = {
          version: 1, savedAt: Date.now(), address: address(), retryStep: 'server', step: 'server', macTarget: null, failure: null,
          server: {
            from: failed.from_sha, to: failed.to_sha, priorAttempt: failed.attempt_id, receipt: null, deadline: null,
            machines: (selected!.machines ?? []).filter(machine => machine.attempt_id === failed.attempt_id && machine.changed &&
              machine.state !== 'unavailable').map(({ machine_id, target_build_id }) => ({ machine_id, target_build_id })),
            minimumBridge: selected!.available?.app_sha === failed.to_sha
              ? selected!.available.compatibility?.desktop_shell.minimum_bridge_version : undefined,
          },
        };
        changed();
        void begin(run, 'retry');
        return;
      }
      run = {
        version: 1, savedAt: Date.now(), address: address(), retryStep: null, step: selected ? 'server' : 'mac', macTarget: null, failure: null,
        server: selected ? {
          from: selected.app_sha, to: selected.available!.app_sha,
          priorAttempt: selected.attempt?.attempt_id ?? null, receipt: null, deadline: null,
          machines: (selected.available_machines ?? []).filter(machine => machine.changed && machine.state !== 'unavailable')
            .map(({ machine_id, target_build_id }) => ({ machine_id, target_build_id })),
          minimumBridge: selected.available?.compatibility?.desktop_shell.minimum_bridge_version,
        } : null,
      };
      changed();
      void begin(run, 'confirm');
    },
    async retry() {
      if (view.phase === 'check_issue' && view.retry) return this.loadOffer();
      if (view.phase === 'failed' && view.retry && run) {
        operation.abort();
        operation = new AbortController();
        void begin(run, 'retry');
      }
    },
    dismiss: () => {
      if (view.phase === 'running' || view.phase === 'late') return false;
      if (run) clear(run);
      stop();
      return true;
    },
    current: () => run !== null,
    stop,
  };
}
