import type { App, BrowserWindow } from 'electron';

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
