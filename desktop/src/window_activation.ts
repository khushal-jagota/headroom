import type { App, BrowserWindow } from 'electron';
import type { DesktopUpdateRun } from './updates/contracts';
import { DESKTOP_UPDATE_URL, UPDATE_PAGE_READY_MS } from './updates/configuration';

/** Start the local page before any workspace wait. Never replace it when the connection returns. */
export async function openFirstWindow(
  update: DesktopUpdateRun,
  open: (url: string, resume?: () => void) => void,
  prepareWorkspace: () => Promise<string>,
): Promise<void> {
  const restored = update.current();
  if (restored) open(DESKTOP_UPDATE_URL, update.resume);
  const workspace = await prepareWorkspace();
  if (!restored) open(workspace);
}

/** Electron's first paint can be empty. Only a restored page waits for its own signal. */
export function showWhenReady(window: BrowserWindow, maximized: boolean, resume?: () => void): (() => void) | undefined {
  const show = () => {
    if (maximized) window.maximize();
    window.show();
  };
  if (!resume) {
    window.once('ready-to-show', show);
    return;
  }
  let pending = true;
  const reveal = () => {
    if (!pending) return;
    pending = false;
    clearTimeout(timer);
    show();
    resume();
  };
  const timer = setTimeout(reveal, UPDATE_PAGE_READY_MS);
  window.once('closed', () => {
    pending = false;
    clearTimeout(timer);
  });
  return reveal;
}

export function focusWindow(app: App, window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
  app.focus({ steal: true });
}

/** Reuse the current document, including any draft or update in progress. */
export function handleWindowActivation(app: App, current: () => BrowserWindow | null, reopen: () => void): void {
  app.on('activate', () => {
    if (!current()) reopen();
  });
  app.on('second-instance', () => {
    const window = current();
    if (window) focusWindow(app, window);
    else reopen();
  });
}
