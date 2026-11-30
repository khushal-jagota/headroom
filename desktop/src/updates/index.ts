// Native update control. No IPC channel exposes this module to screens or artifacts.
import { BrowserWindow, dialog, autoUpdater as nativeUpdater } from 'electron';
import { autoUpdater } from 'electron-updater';
import { fetchDesktopCompatibility } from '../server_meta';
import { DESKTOP_BRIDGE_VERSION } from '../bridge_version';
import type { ShellUpdates } from './contracts';
import { BLOCKED_RETRY_MS, CHECK_INTERVAL_MS, NO_WINDOW_DELAY_MS } from './configuration';
import { updateFeed } from './feed';
import { windowlessInstall } from './lifecycle';

/** One downloaded release, with the bridge version that its own update metadata declares. */
interface Candidate { bridgeVersion: number }

/** A native caller must wait for true before it activates screens with this bridge floor. */
export function startShellUpdates(serverAddress: () => string | null, readinessChanged: () => void = () => {}): ShellUpdates {
  // Squirrel.Mac stages one release per process: after it stages one, it refuses further checks
  // until the app relaunches. `verifying` waits for the native result, and only that result moves
  // it to `verified`. So each native result belongs to the one candidate of this process.
  let verifying: Candidate | null = null;
  let verified: Candidate | null = null;
  let checking: Promise<void> | undefined;
  let lastCheckStarted = -Infinity;
  let checkOutcome: 'none' | 'failed' | 'done' = 'none';
  let stopped = false;
  let requiredBridgeVersion = 0;
  let offeredFloor = 0;
  let remindAt = 0;
  let dialogOpen = false;
  let serverGeneration = 0;

  const logError = (error: unknown): void => { console.warn('Desktop update:', error); };
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;

  function install(relaunch: boolean): void {
    autoUpdater.autoRunAppAfterInstall = relaunch;
    autoUpdater.quitAndInstall();
  }

  const installLifecycle = windowlessInstall({
    now: Date.now,
    schedule: (callback, delay) => { const timer = setTimeout(callback, delay); timer.unref(); return timer; },
    cancel: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  }, () => BrowserWindow.getAllWindows().length, () => {
    if (!dialogOpen) install(false);
  }, NO_WINDOW_DELAY_MS);

  /** While the server needs a newer bridge, offer the restart, or say why the app cannot update yet. */
  async function offer(): Promise<void> {
    const floor = requiredBridgeVersion;
    if (stopped || dialogOpen || checking || floor <= DESKTOP_BRIDGE_VERSION) return;
    if (floor === offeredFloor && Date.now() < remindAt) return;
    const candidate = verified;
    // A pending verification or a first check still running decides the state soon.
    if (candidate === null && (verifying !== null || checkOutcome === 'none')) return;
    const ready = candidate !== null && candidate.bridgeVersion >= floor;
    const generation = serverGeneration;
    offeredFloor = floor;
    dialogOpen = true;
    let retry = false;
    try {
      if (candidate !== null) {
        // A staged release below the floor still needs this restart. The relaunched app can then
        // fetch the newer release, which this process cannot stage.
        const result = await dialog.showMessageBox({
          type: 'info',
          title: 'Restart Panels',
          message: ready ? 'Panels needs to restart for its new screens.' : 'Panels needs to restart to continue its update.',
          detail: ready ? 'Your agents keep running.' : 'Panels can ask to restart once more. Your agents keep running.',
          buttons: ['Restart Panels', 'Later'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        });
        if (!stopped && generation === serverGeneration && floor === requiredBridgeVersion && verified === candidate && result.response === 0) install(true);
      } else {
        const result = await dialog.showMessageBox({
          type: 'warning',
          title: 'Update Panels',
          message: checkOutcome === 'failed' ? 'Panels could not download its update.' : 'No Panels update for this server is available yet.',
          detail: 'Panels tries again every few minutes. Your agents keep running.',
          buttons: ['Try Again', 'Later'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        });
        retry = !stopped && result.response === 0;
      }
      remindAt = retry ? 0 : Date.now() + BLOCKED_RETRY_MS;
    } finally {
      dialogOpen = false;
      installLifecycle.windowChanged();
      if (retry) void check();
      else if (generation !== serverGeneration || floor !== requiredBridgeVersion || verified !== candidate) void offer().catch(logError);
    }
  }

  function check(): Promise<void> {
    if (checking) return checking;
    // Squirrel cannot stage a second release in this process. The next launch checks again.
    if (stopped || verified !== null) return Promise.resolve();
    lastCheckStarted = Date.now();
    checking = (async () => {
      try {
        autoUpdater.setFeedURL({ provider: 'generic', url: await updateFeed() });
        const result = await autoUpdater.checkForUpdates();
        // The error event reports a failed download but does not consume its rejection.
        if (!stopped && result?.isUpdateAvailable && verifying === null && verified === null) await autoUpdater.downloadUpdate();
        checkOutcome = 'done';
      } catch (error) {
        // A download can fail after its candidate event with no native result.
        if (verifying !== null) { verifying = null; installLifecycle.downloadPending(); }
        checkOutcome = 'failed';
        logError(error);
      }
    })().finally(() => {
      checking = undefined;
      void offer().catch(logError);
    });
    return checking;
  }

  async function requireBridgeVersion(required: number): Promise<boolean> {
    if (!Number.isSafeInteger(required) || required < 0) throw new Error('Invalid required desktop bridge version');
    requiredBridgeVersion = required;
    if (required <= DESKTOP_BRIDGE_VERSION) return true;
    if (verified === null && verifying === null && Date.now() - lastCheckStarted >= BLOCKED_RETRY_MS) void check();
    // The screens' check repeats this call, so it must not wait for the dialog.
    void offer().catch(logError);
    return false;
  }

  async function checkCompatibility(): Promise<void> {
    const address = serverAddress();
    if (!address || stopped) return;
    try {
      const compatibility = await fetchDesktopCompatibility(address);
      // A result for the previous server cannot prompt after Change Server.
      if (stopped || address !== serverAddress()) return;
      await requireBridgeVersion(compatibility.minimum_bridge_version);
    } catch (error) {
      logError(error);
    }
  }

  // electron-updater emits this when the ZIP is ready, then hands the ZIP to Squirrel for verification.
  const candidateDownloaded = (info: unknown): void => {
    const { panelsBridgeVersion } = (info ?? {}) as { panelsBridgeVersion?: unknown };
    verifying = {
      bridgeVersion: typeof panelsBridgeVersion === 'number' && Number.isSafeInteger(panelsBridgeVersion) && panelsBridgeVersion >= 1 ? panelsBridgeVersion : 0,
    };
    installLifecycle.downloadPending();
  };
  // Squirrel emits this after it verifies the signature of the release that is verifying.
  const nativeDownloaded = (): void => {
    if (verifying === null) return;
    verified = verifying;
    verifying = null;
    installLifecycle.downloaded();
    readinessChanged();
    void offer().catch(logError);
  };
  const nativeError = (): void => {
    if (verifying === null) return;
    verifying = null;
    checkOutcome = 'failed';
    installLifecycle.downloadPending();
    void offer().catch(logError);
  };
  autoUpdater.on('error', logError);
  autoUpdater.on('update-downloaded', candidateDownloaded);
  nativeUpdater.on('update-downloaded', nativeDownloaded);
  nativeUpdater.on('error', nativeError);
  const interval = setInterval(() => {
    void check();
    void checkCompatibility();
  }, CHECK_INTERVAL_MS);
  interval.unref();
  void check();
  void checkCompatibility();
  installLifecycle.windowChanged();

  return {
    windowChanged: installLifecycle.windowChanged,
    requireBridgeVersion,
    readyToInstall: () => !stopped && verified !== null,
    restartToUpdate: () => { if (!stopped && verified !== null) install(true); },
    serverChanged: () => {
      serverGeneration++;
      requiredBridgeVersion = 0;
      offeredFloor = 0;
      remindAt = 0;
      void checkCompatibility();
    },
    stop: () => {
      stopped = true;
      installLifecycle.stop();
      clearInterval(interval);
      // Downloads can still fail while the process quits. Keep the error listener attached.
      autoUpdater.removeListener('update-downloaded', candidateDownloaded);
      nativeUpdater.removeListener('update-downloaded', nativeDownloaded);
      nativeUpdater.removeListener('error', nativeError);
    },
  };
}
