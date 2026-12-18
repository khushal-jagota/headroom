// The native side of the Panels desktop app.
//
// It holds one server address, serves the screens from the app's own scheme, and forwards
// their requests to that server. It also shows the server's notifications through macOS.
// The pages run in the sandbox with context isolation and no Node. They reach the native
// side only through the bridge in bridge.ts.
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  session,
  shell,
  type IpcMainInvokeEvent,
  type WebContents,
  type MenuItemConstructorOptions,
} from 'electron';
import { join } from 'node:path';
import {
  ADDRESS_PAGE_HOST,
  ADDRESS_PAGE_URL,
  SCREENS_HOST,
  SCREEN_RECOVERY_HOST,
  SCREEN_RECOVERY_URL,
  SCREENS_URL,
  handleAppScheme,
  PACKED,
  forward,
  selectScreenPresentation,
  registerAppScheme,
} from './app_scheme';
import { bridgeChannel, RESUME_CHANNEL, WINDOW_STATE_CHANNEL, type DesktopWindowState, type ServerAddressResult } from './bridge';
import { keepLastSessionFor, lastScreenUrl, rememberLastScreen } from './last_session';
import { holdNotificationStream } from './notifications';
import { checkServerAddress, loadStoredServerAddress, localServerAddress, serverAddress, storeServerAddress } from './server_address';
import { DESKTOP_UPDATE_HOST, DESKTOP_UPDATE_URL } from './updates/configuration';
import { focusWindow, handleWindowActivation, openFirstWindow, showWhenReady } from './window_activation';
import { rememberWindowPlace, savedWindowBounds } from './window_place';
import { startShellUpdates } from './updates';
import { updateStore } from './updates/store';
import { desktopUpdateRun } from './updates/run';
import { desktopUpdateServer } from './updates/server';
import { prepareApplicationLocation } from './application_location';
import type { ShellUpdates } from './updates/contracts';
import { DESKTOP_BRIDGE_VERSION } from './bridge_version';
import { desktopIdentity } from './client_identity';
import { isScreenEntryPath, routeLink, USER_ACTION_INPUTS, userJustActed, type LinkRoute } from './link_routing';
import { ScreenStore } from './screens/store';
import { ScreenController } from './screens/controller';
import { SCREEN_CHECK_INTERVAL_MS, SCREEN_READY_POLL_MS, SCREEN_START_TIMEOUT_MS } from './screens/configuration';
import { endNetLog, netLogIsOn, resumeNetLog, startNetLogForADay, startPowerLog } from './connection_log';

// Tests give each run its own data folder, so runs share no stored address or window place.
if (process.env.PANELS_DESKTOP_USER_DATA) app.setPath('userData', process.env.PANELS_DESKTOP_USER_DATA);

// The lock and the confirmation belong to the same user data directory.
// Direct launches can bypass macOS's normal single-instance behavior.
const packagedMac = app.isPackaged && process.platform === 'darwin';
if (packagedMac && !app.requestSingleInstanceLock()) app.exit(0);

registerAppScheme();

// Electron places the lights' top-left corner. The lights stand in the sidebar's top card (the
// web app's Stage, --stage-gap 8 and --stage-card-height 44 in assets/tokens.css): the first
// light's left edge 14 inside the card, at x 22, and their centres on the card's centre, y 30.
// A light is 14 tall, so its top is at y 23.
const TRAFFIC_LIGHT_POSITION = { x: 22, y: 23 };

let mainWindow: BrowserWindow | null = null;
let startingFirstWindow = true;
let showRestoredWindow: (() => void) | undefined;
let preparingScreens = 0;
let shellUpdates: ShellUpdates | undefined;
let screens: ScreenController;
let screenRecovery = false;
let screenInterval: ReturnType<typeof setInterval> | undefined;

const updateRun = desktopUpdateRun({
  address: serverAddress,
  store: updateStore,
  server: () => {
    const address = serverAddress();
    return address ? desktopUpdateServer(address) : null;
  },
  checkMac: async () => shellUpdates?.checkForOffer() ?? false,
  installMac: (...args) => shellUpdates!.installForUpdate(...args),
  changed: () => {
    Menu.setApplicationMenu(applicationMenu());
    // A restored failure does not poll the bridge. A superseded build must
    // release that window as soon as the server answers, too.
    if (updateRun.view().phase === 'done' && mainWindow?.webContents.getURL() === DESKTOP_UPDATE_URL)
      returnFromUpdate(updateRun.result()?.completedAt != null);
  },
});

function createWindow(resume?: () => void): BrowserWindow {
  const { bounds, maximized } = savedWindowBounds();
  const window = new BrowserWindow({
    ...bounds,
    title: 'Panels',
    // The page colour (`--surface-1`), so the window does not flash another colour on load.
    backgroundColor: '#121212',
    // On macOS, no system title bar: the traffic lights sit centred on the app's own 52px top
    // row. Other systems keep their own frame, and the page draws no top row there.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: TRAFFIC_LIGHT_POSITION } : {}),
    // At 720px or less the screens change to the phone layout, which the window never shows.
    minWidth: 900,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  shellUpdates?.windowChanged();
  showRestoredWindow = showWhenReady(window, maximized, resume);
  rememberWindowPlace(window);
  rememberLastScreen(window);
  sendLinksToTheBrowser(window);
  observeScreenStart(window);
  sendWindowState(window);
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
      showRestoredWindow = undefined;
      // The picture belongs to this window's screen.
      updateBackdrop = null;
    }
    shellUpdates?.windowChanged();
  });
  return window;
}

/** The page dims the top row while another app has focus and drops the lights' space in full screen. */
function sendWindowState(window: BrowserWindow): void {
  const send = () => {
    if (window.isDestroyed()) return;
    const state: DesktopWindowState = { focused: window.isFocused(), fullScreen: window.isFullScreen() };
    window.webContents.send(WINDOW_STATE_CHANNEL, state);
  };
  window.on('focus', send);
  window.on('blur', send);
  window.on('enter-full-screen', send);
  window.on('leave-full-screen', send);
  window.webContents.on('dom-ready', send);
}

function openWindow(url: string, resume?: () => void): BrowserWindow {
  mainWindow ??= createWindow(resume);
  const target = screenRecovery && new URL(url).host === SCREENS_HOST ? SCREEN_RECOVERY_URL : url;
  void mainWindow.loadURL(target).catch(error => console.warn('Desktop window load:', error));
  return mainWindow;
}

/** Prepare the current server copy before a notification or Dock navigation. */
async function openScreensWindow(url: string, reconnect = false): Promise<BrowserWindow | null> {
  if (updateRun.current()) return openWindow(DESKTOP_UPDATE_URL);
  mainWindow ??= createWindow();
  const window = mainWindow;
  preparingScreens++;
  try {
    if (reconnect) await screens.connect();
    else await screens.prepare();
    if (window.isDestroyed()) return null;
    void window.loadURL(screenRecovery ? SCREEN_RECOVERY_URL : url);
    return window;
  } finally { preparingScreens--; }
}

/** The screen the person left, as a still picture. The update page shows its confirm over it, so
 *  pressing Update changes nothing on screen until the person confirms. The picture comes first:
 *  saving the screens for replacement puts a pause over them. */
let updateBackdrop: string | null = null;

async function openUpdatePage(): Promise<void> {
  updateBackdrop = null;
  const window = mainWindow;
  if (window && !window.isDestroyed() && isScreensDocument(window.webContents.getURL())) {
    try {
      const picture = await window.webContents.capturePage();
      updateBackdrop = picture.isEmpty() ? null : `data:image/jpeg;base64,${picture.toJPEG(90).toString('base64')}`;
    } catch (error) { console.warn('Desktop update backdrop:', error); }
  }
  if (!await prepareScreenReplacement()) {
    updateBackdrop = null;
    void dialog.showMessageBox({
      type: 'warning',
      message: 'Panels could not save the current screen for the update. Try again.',
    });
    return;
  }
  openWindow(DESKTOP_UPDATE_URL);
}

/** A finished update hands back to the screens, with Updated on their first paint. Only the
 *  load that hands back carries the mark, so no later load can show Updated. */
function withUpdatedMark(url: string): string {
  const next = new URL(url);
  next.searchParams.set('updated', app.getVersion());
  return next.href;
}

async function prepareScreenReplacement(): Promise<boolean> {
  const window = mainWindow;
  if (!window || !isScreensDocument(window.webContents.getURL())) return true;
  try {
    return await window.webContents.executeJavaScript('window.__panelsPrepareScreenReplacement?.()') !== false;
  } catch (error) {
    console.warn('Desktop screen handoff:', error);
    return false;
  }
}

function returnFromUpdate(updated = false): void {
  updateBackdrop = null;
  if (serverAddress()) void openScreensWindow(updated ? withUpdatedMark(lastScreenUrl()) : lastScreenUrl());
  else openWindow(ADDRESS_PAGE_URL);
}

/** A click on a notification opens its link in the screens, and brings the window forward. */
async function openRoute(route: string): Promise<void> {
  const url = new URL(route, SCREENS_URL);
  if (url.protocol !== 'panels:' || url.host !== SCREENS_HOST) return;
  const window = await openScreensWindow(url.href);
  if (window) focusWindow(app, window);
}

/** The last screen if the app holds a server. Otherwise ask where the server lives. */
async function firstPage(updated: boolean): Promise<string> {
  const stored = serverAddress();
  if (stored) {
    // A switch that stopped part way still leaves the old server's session to delete.
    await keepLastSessionFor(stored).catch(() => undefined);
    return updated ? withUpdatedMark(lastScreenUrl()) : lastScreenUrl();
  }
  return ADDRESS_PAGE_URL;
}

/** Use a typed address. A different server's session is deleted before the address is stored. */
async function switchServer(typed: string): Promise<ServerAddressResult> {
  const result = await checkServerAddress(typed);
  if (!result.ok) return result;
  try {
    await keepLastSessionFor(result.address);
  } catch {
    return { ok: false, problem: 'The app could not clear the data it kept for the last server.' };
  }
  storeServerAddress(result.address);
  updateRun.stop();
  shellUpdates?.serverChanged();
  return result;
}

// Every link the page follows or opens in a new window passes here, and each ends in one of
// five places: the default browser, a page of the app, the app that owns its scheme, nowhere,
// or a message that says why not. link_routing.ts holds the rule.
function sendLinksToTheBrowser(window: BrowserWindow): void {
  watchUserActions(window.webContents);
  window.webContents.setWindowOpenHandler(({ url }) => {
    openLink(window, url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    const target = new URL(url);
    // Update from the screens: keep a picture of them for the confirm to stand over.
    if (target.href === DESKTOP_UPDATE_URL && isScreensDocument(window.webContents.getURL())) {
      event.preventDefault();
      void openUpdatePage();
      return;
    }
    if (target.protocol === 'panels:' && (target.host !== SCREENS_HOST || isScreenEntryPath(target.pathname))) return;
    event.preventDefault();
    openLink(window, url);
  });
}

/** When the person last clicked or pressed a key in each window. Only native input counts, so
 *  a page script cannot fake it. */
const lastUserAction = new WeakMap<WebContents, number>();

function watchUserActions(contents: WebContents): void {
  contents.on('input-event', (_event, input) => {
    if (USER_ACTION_INPUTS.has(input.type)) lastUserAction.set(contents, Date.now());
  });
}

function linkRoute(contents: WebContents, link: string): LinkRoute {
  return routeLink(link, {
    serverAddress: serverAddress(),
    screensUrl: SCREENS_URL,
    userJustActed: userJustActed(lastUserAction.get(contents) ?? 0, Date.now()),
  });
}

function openLink(window: BrowserWindow, link: string): void {
  if (window.isDestroyed()) return;
  const route = linkRoute(window.webContents, link);
  switch (route.kind) {
    case 'screen':
      void window.loadURL(route.url);
      return;
    case 'browser':
      shell.openExternal(route.url).catch((error: Error) => refuseLink(window, link, `The browser would not open it: ${error.message}`));
      return;
    case 'app':
      shell.openExternal(route.url).catch((error: Error) => refuseLink(window, link, `No app would open it: ${error.message}`));
      return;
    case 'ignore':
      return;
    case 'refuse':
      refuseLink(window, link, route.reason);
  }
}

/**
 * A frame inside the page, such as an artifact, that navigates to a scheme the browser cannot
 * show asks Electron to open it outside, and Electron asks this permission first. The same
 * rule answers it, so a page script cannot open an app or a refused scheme that way either.
 * Every other permission keeps Electron's default, which grants it.
 */
function answerPermissionRequests(): void {
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'openExternal') return callback(true);
    const link = 'externalURL' in details ? details.externalURL : undefined;
    const route = link ? linkRoute(contents, link) : null;
    callback(route?.kind === 'browser' || route?.kind === 'app');
  });
}

/** The click had no result the person could see, so say why. */
function refuseLink(window: BrowserWindow, link: string, reason: string): void {
  if (window.isDestroyed()) return;
  void dialog.showMessageBox(window, { type: 'info', message: 'Panels could not open this link.', detail: `${link}\n\n${reason}` });
}

// Setup actions answer only the setup origin. Recovery retry has its own origin below.
// An artifact can invoke the
// parent's bridge as the top app frame, so a frame check alone is not sufficient.
function fromAddressPage(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;
  const url = new URL(frame.url);
  return url.protocol === 'panels:' && url.host === ADDRESS_PAGE_HOST;
}

// Read-only calls answer the main frame of the app and setup. A frame check alone does not
// keep artifacts out, but these calls give an artifact nothing that its own requests lack.
function fromAppOrAddressPage(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;
  const url = new URL(frame.url);
  return url.protocol === 'panels:' && [ADDRESS_PAGE_HOST, SCREENS_HOST].includes(url.host);
}

function assertUpdatePage(event: IpcMainInvokeEvent): void {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || event.sender !== mainWindow?.webContents)
    throw new Error('Only the bundled update page can control Mac updates.');
  const url = new URL(frame.url);
  if (url.protocol !== 'panels:' || url.host !== DESKTOP_UPDATE_HOST)
    throw new Error('Only the bundled update page can control Mac updates.');
}

function answerBridgeCalls(): void {
  ipcMain.handle(bridgeChannel('macUpdateAvailable'), (event) => {
    if (!fromAppOrAddressPage(event)) return false;
    return shellUpdates?.available() ?? false;
  });
  ipcMain.handle(bridgeChannel('supportsDesktopUpdate'), (event) =>
    fromAppOrAddressPage(event) && shellUpdates !== undefined);
  ipcMain.handle(bridgeChannel('desktopUpdateResult'), (event) =>
    fromAppOrAddressPage(event) ? updateRun.result() : null);
  ipcMain.handle(bridgeChannel('desktopUpdatePage'), (event) => {
    assertUpdatePage(event);
    return { backdrop: updateBackdrop, version: app.getVersion() };
  });
  ipcMain.handle(bridgeChannel('desktopUpdate'), async (event, action: unknown) => {
    assertUpdatePage(event);
    switch (action) {
      case 'open': await updateRun.loadOffer(); break;
      case 'ready': showRestoredWindow?.(); break;
      case 'status': break;
      case 'confirm': updateRun.confirm(); break;
      case 'retry': await updateRun.retry(); break;
      case 'dismiss':
        if (updateRun.dismiss()) returnFromUpdate();
        break;
      default: throw new Error('Unknown Mac update action.');
    }
    return updateRun.view();
  });
  ipcMain.handle(bridgeChannel('retryScreens'), async (event) => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || new URL(frame.url).host !== SCREEN_RECOVERY_HOST
      || new URL(frame.url).protocol !== 'panels:') throw new Error('Only recovery can retry screens.');
    await screens.retry();
    return !screens.recovery;
  });
  ipcMain.handle(bridgeChannel('localServerAddress'), (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can read the local address.');
    return localServerAddress();
  });
  ipcMain.handle(bridgeChannel('returnToServer'), (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can return to the server.');
    if (serverAddress()) void event.sender.loadURL(lastScreenUrl());
  });
  ipcMain.handle(bridgeChannel('storedServerAddress'), (event) => {
    if (!fromAppOrAddressPage(event)) throw new Error('Only the app can read the server address.');
    return serverAddress();
  });
  ipcMain.handle(bridgeChannel('liveConnection'), (event) => {
    if (!fromAppOrAddressPage(event)) throw new Error('Only the app can open a live connection.');
    const address = serverAddress();
    return address ? { address, identity: desktopIdentity() } : null;
  });
  ipcMain.handle(bridgeChannel('useServerAddress'), async (event, typed: unknown) => {
    if (!fromAddressPage(event)) throw new Error('Only the address page can change the server address.');
    if (updateRun.current()) throw new Error('Finish the update before changing servers.');
    if (typeof typed !== 'string') throw new Error('The address must be text.');
    const result = await switchServer(typed);
    if (result.ok) {
      holdNotificationStream(openRoute);
      await openScreensWindow(lastScreenUrl(), true);
    }
    return result;
  });
}

/** A passive marker proves that the main document mounted the screens, not just HTML. */
function isScreensDocument(address: string): boolean {
  if (!address) return false;
  try {
    const url = new URL(address);
    return url.protocol === 'panels:' && url.host === SCREENS_HOST && isScreenEntryPath(url.pathname);
  } catch { return false; }
}

function observeScreenStart(window: BrowserWindow): void {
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
  window.webContents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
    if (!mainFrame || inPlace) return;
    clear();
    if (!screens?.store.pending || !isScreensDocument(url)) return;
    const token = navigation;
    watchdog = setTimeout(() => {
      if (token === navigation && screens.store.pending && !window.isDestroyed()) {
        clear();
        screens.failed();
      }
    }, SCREEN_START_TIMEOUT_MS);
  });
  window.webContents.on('did-finish-load', () => {
    if (!screens?.store.pending || !isScreensDocument(window.webContents.getURL())) return;
    const token = navigation;
    const poll = async (): Promise<void> => {
      if (window.isDestroyed() || token !== navigation || !screens.store.pending) return;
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
    if (mainFrame && code !== -3) { clear(); if (isScreensDocument(url)) screens?.failed(); }
  });
  window.webContents.on('render-process-gone', () => { clear(); if (isScreensDocument(window.webContents.getURL())) screens?.failed(); });
  window.on('closed', clear);
}

function applicationMenu(): Menu {
  const changeServer: MenuItemConstructorOptions = {
    label: 'Change Server…',
    enabled: !updateRun.current(),
    click: () => openWindow(ADDRESS_PAGE_URL),
  };
  const checkForUpdates: MenuItemConstructorOptions = {
    label: 'Check for Updates…',
    visible: shellUpdates !== undefined,
    enabled: !updateRun.current(),
    click: () => { void openUpdatePage(); },
  };
  const retryScreens: MenuItemConstructorOptions = {
    label: 'Try Screens Again',
    click: () => { void screens.retry(); },
  };
  const netLogSwitch: MenuItemConstructorOptions = {
    label: 'Record Network Log for a Day',
    type: 'checkbox',
    checked: netLogIsOn(),
    click: (item) => {
      const rebuild = () => Menu.setApplicationMenu(applicationMenu());
      void (item.checked ? startNetLogForADay(rebuild) : endNetLog().then(rebuild));
    },
  };
  const template: MenuItemConstructorOptions[] =
    process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              checkForUpdates,
              { type: 'separator' },
              changeServer,
              retryScreens,
              netLogSwitch,
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
          { role: 'fileMenu' },
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
        ]
      : [
          { label: 'File', submenu: [changeServer, retryScreens, netLogSwitch, { type: 'separator' }, { role: 'quit' }] },
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
        ];
  return Menu.buildFromTemplate(template);
}

void app.whenReady().then(async () => {
  if (!await prepareApplicationLocation()) return;
  handleAppScheme();
  answerPermissionRequests();
  powerMonitor.on('resume', () => {
    const resumedAt = Date.now();
    const contents = mainWindow?.webContents;
    if (contents && isScreensDocument(contents.getURL())) contents.send(RESUME_CHANNEL, resumedAt);
  });
  startPowerLog();
  await resumeNetLog(() => Menu.setApplicationMenu(applicationMenu()));
  loadStoredServerAddress();
  let reopenedUpdated = false;
  if (packagedMac) {
    updateRun.restore(app.getVersion());
    // The Mac app reopened on the version it installed: it opens on Updated.
    reopenedUpdated = updateRun.result()?.completedAt != null;
    shellUpdates = startShellUpdates(serverAddress, updateRun.current);
  }
  screens = new ScreenController(new ScreenStore(join(app.getPath('userData'), 'screens'), PACKED), {
    address: serverAddress,
    canActivate: () => startingFirstWindow || preparingScreens > 0 || (mainWindow !== null && (isScreensDocument(mainWindow.webContents.getURL()) || new URL(mainWindow.webContents.getURL() || ADDRESS_PAGE_URL).host === SCREEN_RECOVERY_HOST)),
    prepareActivation: prepareScreenReplacement,
    cancelActivation: async () => {
      const window = mainWindow;
      if (!window || !isScreensDocument(window.webContents.getURL())) return;
      try {
        await window.webContents.executeJavaScript('window.__panelsCancelScreenReplacement?.()');
      } catch (error) { console.warn('Desktop screen handoff cancellation:', error); }
    },
    request: (path, signal) => {
      const url = new URL(path, SCREENS_URL);
      return forward(new Request(url, { signal }), url);
    },
    requireBridgeVersion: (required) => shellUpdates?.requireBridgeVersion(required) ?? Promise.resolve(required <= DESKTOP_BRIDGE_VERSION),
    present: (value, reload) => {
      selectScreenPresentation(value);
      screenRecovery = value.screenRecovery;
      if (!reload || !mainWindow) return;
      const window = mainWindow;
      const host = new URL(window.webContents.getURL() || ADDRESS_PAGE_URL).host;
      if (![SCREENS_HOST, SCREEN_RECOVERY_HOST].includes(host)) return;
      if (screenRecovery) {
        // Recovery belongs to the native shell and survives a failed renderer.
        void window.loadURL(SCREEN_RECOVERY_URL);
      } else if (host === SCREEN_RECOVERY_HOST) {
        void window.loadURL(lastScreenUrl());
      } else {
        // The route lives in the hash. A same-URL load would not replace the document.
        window.webContents.reload();
      }
    },
  });
  answerBridgeCalls();
  Menu.setApplicationMenu(applicationMenu());
  await openFirstWindow(updateRun, openWindow, async () => {
    const first = await firstPage(reopenedUpdated);
    await screens.connect();
    return first;
  });
  startingFirstWindow = false;
  screenInterval = setInterval(() => { void screens.check(); }, SCREEN_CHECK_INTERVAL_MS);
  screenInterval.unref();
  holdNotificationStream(openRoute);
  // Dock activation and a direct second launch share the closed-window route.
  handleWindowActivation(app, () => mainWindow, () => {
    if (serverAddress()) void openScreensWindow(lastScreenUrl());
    else openWindow(ADDRESS_PAGE_URL);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (shellUpdates?.interceptQuit()) {
    event.preventDefault();
    return;
  }
  updateRun.stop();
  if (screenInterval) clearInterval(screenInterval);
  screens?.stop();
  shellUpdates?.stop();
});
