import type { BrowserWindow } from 'electron';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isScreenEntryPath } from '../link_routing';
import { MAX_SCREEN_LOG_BYTES, SCREEN_READY_POLL_MS, SCREEN_START_TIMEOUT_MS, SCREENS_HOST } from './configuration';
import type { ScreenFailure } from './contracts';
import type { ScreenController } from './controller';

export function isScreensDocument(address: string): boolean {
  if (!address) return false;
  try {
    const url = new URL(address);
    return url.protocol === 'panels:' && url.host === SCREENS_HOST && isScreenEntryPath(url.pathname);
  } catch { return false; }
}

// Keep native evidence even when the next document opens successfully.
// Do not include the route, server address or artifact contents.
function logScreenFailure(folder: string, screens: ScreenController, failure: ScreenFailure): void {
  try {
    mkdirSync(folder, { recursive: true });
    const record = { at: new Date().toISOString(), ...failure, startupPending: screens.store.pending, reopening: screens.reopening };
    const file = join(folder, 'screen-failures.jsonl');
    const line = JSON.stringify(record) + '\n';
    const bytes = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (bytes + Buffer.byteLength(line) > MAX_SCREEN_LOG_BYTES) renameSync(file, file + '.1');
    appendFileSync(file, line);
  } catch (error) {
    console.warn('Desktop screen failure log:', error);
  }
}

// A passive marker proves that the main document mounted the screens, not just HTML.
export function observeScreenStart(window: BrowserWindow, screens: ScreenController, logFolder: string): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let navigation = 0;
  const clear = () => {
    if (timer) clearTimeout(timer);
    if (watchdog) clearTimeout(watchdog);
    timer = undefined;
    watchdog = undefined;
    navigation++;
  };
  const failed = (failure: ScreenFailure) => {
    clear();
    logScreenFailure(logFolder, screens, failure);
    screens.failed(failure);
  };
  window.webContents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
    if (!mainFrame || inPlace) return;
    clear();
    if (!screens.awaitingReady || !isScreensDocument(url)) return;
    const token = navigation;
    watchdog = setTimeout(() => {
      if (token === navigation && screens.awaitingReady && !window.isDestroyed()) {
        failed({ event: 'timeout', reason: 'panelsReady' });
      }
    }, SCREEN_START_TIMEOUT_MS);
  });
  window.webContents.on('did-finish-load', () => {
    if (!screens.awaitingReady || !isScreensDocument(window.webContents.getURL())) return;
    const token = navigation;
    const poll = async (): Promise<void> => {
      if (window.isDestroyed() || token !== navigation || !screens.awaitingReady) return;
      try {
        const ready = await window.webContents.executeJavaScript('document.documentElement.dataset.panelsReady === "true"');
        if (token !== navigation) return;
        if (ready) { clear(); screens.ready(); return; }
      } catch { /* A navigation can replace this document during the read. */ }
      if (token === navigation) timer = setTimeout(() => { void poll(); }, SCREEN_READY_POLL_MS);
    };
    void poll();
  });
  window.webContents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
    if (mainFrame && code !== -3 && isScreensDocument(url)) failed({ event: 'did-fail-load', code });
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    if (isScreensDocument(window.webContents.getURL())) failed({ event: 'render-process-gone', reason: details.reason });
  });
  window.on('closed', clear);
}
