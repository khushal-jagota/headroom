import { app, autoUpdater, BrowserWindow, dialog } from 'electron';
import { rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { DESKTOP_BRIDGE_VERSION } from '../bridge_version';
import { fetchDesktopCompatibility } from '../server_meta';
import { BLOCKED_RETRY_MS, CHECK_INTERVAL_MS, NO_WINDOW_DELAY_MS, WAITING_CHECK_INTERVAL_MS } from './configuration';
import type { ShellUpdates, VerifiedDesktopUpdate } from './contracts';
import { windowlessInstall } from './lifecycle';
import { DesktopReleaseSource, prepareNativeInstall } from './package';

export function startShellUpdates(
  serverAddress: () => string | null,
  runActive: () => boolean,
): ShellUpdates {
  const source = new DesktopReleaseSource();
  let verified: VerifiedDesktopUpdate | null = null;
  let offered = false;
  let issue: Error | null = null;
  let checking: Promise<void> | undefined;
  let installing = false;
  let quittingForInstall = false;
  let stopped = false;
  let lastCheckStarted = -Infinity;
  let floor = 0;
  let remindAt = 0;
  let dialogOpen = false;
  const logError = (error: unknown): void => console.warn('Desktop update:', error);

  const lifecycle = windowlessInstall({
    now: Date.now,
    schedule: (callback, delay) => { const timer = setTimeout(callback, delay); timer.unref(); return timer; },
    cancel: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
  }, () => BrowserWindow.getAllWindows().length, () => {
    if (ready()) void install(false, false).catch(logError);
  }, NO_WINDOW_DELAY_MS);

  function ready(): boolean {
    return !stopped && !quittingForInstall && !installing && !checking && !runActive() && !dialogOpen && offered && !!verified && !issue;
  }

  function check(): Promise<void> {
    if (checking) return checking;
    lastCheckStarted = Date.now();
    lifecycle.downloadPending();
    checking = (async () => {
      try {
        const release = await source.latest();
        if (stopped) return;
        offered = release !== null;
        if (release && release.version !== verified?.version) {
          const next = await source.prepare();
          const previous = verified;
          if (!stopped) {
            verified = next;
            console.info(`Desktop update: verified ${next.version}`);
          }
          const obsolete = stopped ? next : previous;
          if (obsolete) void rm(obsolete.folder, { recursive: true, force: true }).catch(logError);
        }
        issue = null;
      } catch (error) {
        logError(error);
        issue = new Error('Panels could not download or verify the Mac update.', { cause: error });
      }
    })().finally(() => {
      checking = undefined;
      // Set the timer only after a successful check. A failed C never installs the retained B.
      if (ready()) lifecycle.downloaded();
      void offerCompatibility().catch(logError);
    });
    return checking;
  }

  async function latestVerified(requiredBridge = 0): Promise<VerifiedDesktopUpdate | null> {
    // Let an earlier background check finish before looking up the current release.
    if (checking) await checking;
    await check();
    if (issue) throw issue;
    const candidate = verified;
    if (!offered || !candidate) return null;
    if (candidate.bridgeVersion < Math.max(floor, requiredBridge))
      throw new Error('The available Mac update does not support this server yet.');
    return candidate;
  }

  async function install(relaunch: boolean, confirmedRun: boolean, requiredBridge?: number, beforeInstall?: (version: string) => void): Promise<boolean> {
    if (stopped || quittingForInstall || (runActive() && !confirmedRun)) return false;
    if (installing) throw new Error('The Mac app is already ready to restart.');
    installing = true;
    lifecycle.downloadPending();
    try {
      // Resolve a newer release even if this process already verified a previous one.
      const candidate = await latestVerified(requiredBridge);
      if (!candidate || stopped || (confirmedRun && !runActive())) return false;
      beforeInstall?.(candidate.version);
      console.info(`Desktop update: native install requested for ${candidate.version}`);
      await prepareNativeInstall(candidate);
      console.info(`Desktop update: macOS staged ${candidate.version}`);
      quittingForInstall = true;
      if (relaunch) autoUpdater.quitAndInstall();
      else app.quit();
      return true;
    } finally {
      installing = false;
    }
  }

  async function offerCompatibility(): Promise<void> {
    const address = serverAddress();
    if (stopped || installing || runActive() || dialogOpen || checking || floor <= DESKTOP_BRIDGE_VERSION || Date.now() < remindAt) return;
    const canRestart = ready() && verified!.bridgeVersion >= floor;
    dialogOpen = true;
    let tryAgain = false;
    try {
      const result = await dialog.showMessageBox({
        type: canRestart ? 'info' : 'warning',
        title: canRestart ? 'Restart Panels' : 'Update Panels',
        message: canRestart ? 'Panels needs to restart for its new screens.' : issue?.message ?? 'No Mac update for this server is ready yet.',
        detail: 'Your agents keep running.',
        buttons: [canRestart ? 'Restart Panels' : 'Try Again', 'Later'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (stopped || address !== serverAddress() || floor <= DESKTOP_BRIDGE_VERSION || result.response !== 0) return;
      if (canRestart) await install(true, false);
      else tryAgain = true;
    } finally {
      dialogOpen = false;
      remindAt = tryAgain ? 0 : Date.now() + BLOCKED_RETRY_MS;
      if (tryAgain) void check();
      else if (ready()) lifecycle.downloaded();
    }
  }

  async function requireBridgeVersion(required: number): Promise<boolean> {
    if (!Number.isSafeInteger(required) || required < 0) throw new Error('Invalid required desktop bridge version');
    floor = required;
    if (required <= DESKTOP_BRIDGE_VERSION) return true;
    if (!installing && Date.now() - lastCheckStarted >= BLOCKED_RETRY_MS) void check();
    void offerCompatibility().catch(logError);
    return false;
  }

  async function checkCompatibility(): Promise<void> {
    const address = serverAddress();
    if (!address || stopped) return;
    try {
      const compatibility = await fetchDesktopCompatibility(address);
      if (!stopped && address === serverAddress()) await requireBridgeVersion(compatibility.minimum_bridge_version);
    } catch (error) { logError(error); }
  }

  const interval = setInterval(() => {
    const refreshAfter = offered || issue || floor > DESKTOP_BRIDGE_VERSION ? WAITING_CHECK_INTERVAL_MS : CHECK_INTERVAL_MS;
    if (!installing && Date.now() - lastCheckStarted >= refreshAfter) void check();
    void checkCompatibility();
  }, WAITING_CHECK_INTERVAL_MS);
  interval.unref();
  void check();
  void checkCompatibility();
  lifecycle.windowChanged();

  return {
    windowChanged: lifecycle.windowChanged,
    requireBridgeVersion,
    available: () => !stopped && (!installing || runActive()) && (offered || runActive()),
    // The offer reads metadata only. It must not wait for a background ZIP or
    // replace the provider state used by its download.
    checkForOffer: async () => {
      try { return (await new DesktopReleaseSource().latest()) !== null; }
      catch (error) {
        logError(error);
        throw error;
      }
    },
    installForUpdate: (requiredBridge, beforeInstall) => install(true, true, requiredBridge, beforeInstall),
    interceptQuit: () => {
      if (quittingForInstall) return false;
      if (installing) return true;
      if (!ready()) return false;
      void install(false, false).catch(logError);
      return true;
    },
    serverChanged: () => {
      floor = 0;
      remindAt = 0;
      void checkCompatibility();
    },
    stop: () => {
      stopped = true;
      lifecycle.stop();
      clearInterval(interval);
      if (verified) {
        try { rmSync(verified.folder, { recursive: true, force: true }); }
        catch (error) { logError(error); }
      }
    },
  };
}
