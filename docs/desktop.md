# The desktop app

The desktop app is Panels as a Mac app. It is an Electron app that shows the Svelte screens of its server’s release, and it is a window on one Panels server. It does not run a server.

## What it is made of

The app has two sides and a bridge between them.

- **The screens** come from the selected server and stay in the app’s data folder. The app also carries a baseline copy. They run in the sandbox, with context isolation and no Node.
- **The native side** (the Electron main process) holds the one server address, serves the screens, and does the jobs that need the operating system: menus, the window, notifications, and opening links in the browser.
- **The bridge** is one typed object that the preload script gives each page as `window.panels`. One type file defines it, and each call is answered by the native side.

```text
 Panels app
 ┌───────────────────────────────────────────────────────┐
 │ screens (sandbox, no Node)    setup screens            │
 │   relative /api, /files ──┐          │ bridge         │
 │                           ▼          ▼                │
 │ native side:  panels://app scheme, bridge answers     │
 │   serves verified screens, forwards /api and /files ──┼──▶ server
 └───────────────────────────────────────────────────────┘
```

## How the screens reach the server

The screens keep the relative paths they use in the browser. The app serves them from its own scheme, `panels://app`, and the native side forwards every `/api` and `/files` request to the server address. So the screens never need the address, and server paths in the page, such as icons, videos and artifact frames, work as they do in the browser. Only the app's own pages may write through the forward: a write from a page of another site, such as one opened inside an artifact frame, is cancelled.

The forward retains Electron’s native response relay, so a response that the page abandons also releases its server connection. It preserves byte lengths for unchanged responses so video seeking works. When Electron decodes a compressed response, the forward removes the obsolete encoding and length. Requests reach the server from the native side with no Origin header. The forward adds `X-Panels-Client` to every `/api` and `/files` request and replaces any value from the screens. It identifies this installation, its app version, and its native bridge version. The server checks declared desktop versions before writes. Requests with no identity header remain accepted for older callers. Identity supplies version facts, not authority; see [Who may act](authority.md). A server behind Tailscale Serve still gets its identity header from Serve. When the server cannot be reached, the forward fails as a network error, and the page's socket reconnects by itself when the server is back.

The native probe and notification stream send the same installation identity. `desktop/src/bridge_version.ts` defines the bridge version separately from the app version. The updater reads the server's minimum bridge version through `fetchDesktopCompatibility` in `desktop/src/server_meta.ts`. This helper rejects an unavailable or invalid metadata answer. The service worker, which only serves web push, does not run in the app.

A WebSocket cannot pass through the `panels://` relay, so a live socket does not use the forward. The page opens its own socket to the server, as the browser does. For this the bridge has one call, `liveConnection`. It returns the server address and the installation identity together, and the identity is the same value that the forward sends as `X-Panels-Client`. The page sends that identity in the socket's first frame. The main process holds no socket and relays no frames. The call returns null before the first server address is stored. The server accepts the `panels://app` origin on a socket as it does on a write. The screens set no content security policy, so no connection rule needs the server address.

The server names the digest of its installed screens and serves that exact copy. The app checks the digest and every file before use. It also prefetches the admitted waiting release, but activates it only after the server runs that release and the installed bridge meets its requirement. The window reloads without an app restart. The app scheme uses `cache-control: no-store` so Chromium cannot mix files from different copies.

The app keeps the current and previous copies, plus the bundled baseline. A failed start or a crash returns to the previous copy or baseline. The native menu can retry a rejected copy through the same verification and bridge gate. The baseline also supports first setup without a network connection. Old copies are removed after they are no longer needed. An older server gets a shell-owned “This server needs an update” page. Its update press uses the server API.

Screen trust stays with the selected server and its connection, as for the owner’s record and API access. A signed manifest is a later step if the native bridge gains more power. No release on GitHub is needed for screen delivery.

## The server address

First launch uses a step-by-step assistant that asks where the server lives: on this Mac or on another machine. The app never connects to a local server without that choice. The local path offers the default loopback address. The remote path asks for a Tailscale HTTPS address. Both paths ask whether Panels is installed, then offer a connection or the complete installation and first-setup guide, which ships offline from `ops/mac-home/installation.md`. Copy the official install command from the assistant and run it on the chosen machine. Remote access requires Tailscale. The app does not install or run a server.

The app checks the address before it stores it. HTTP works only on loopback. Remote addresses require HTTPS. An address cannot contain credentials, a path, a query, or a fragment. "Change Server…" opens the same flow, with Cancel to return to the current server.

Setup uses the same Svelte build at `panels://setup`, a separate origin with no forwarding of `/api` or `/files`. Its entry does not start the workspace or server queries. Only this origin can change the server through the bridge. When the workspace cannot reach the server, the sidebar shows a compact warning. Its information dialog offers the saved address, retry, and a link to setup. A red dot on the sidebar button signals the warning when the sidebar is hidden. The last session stays visible. The existing change stream restores fresh data after recovery.

## The connection log

The native side keeps its own short log of why the connection dropped, because only it sees two things: the Chromium error that ended a screen request (for example `ERR_NETWORK_CHANGED`, which a change of the Mac's network causes under a live HTTP/2 stream), and the Mac's sleep, wake and screen lock. Chromium reports that error for the whole request, not to the forward, so the log listens to the app scheme's failed requests as well as to a failed forward. The log is a file of up to 200 events in the app's data folder. It goes to the server in one background batch at `POST /api/client-events`, with the app's identity, and a failed send waits for the next try. The menu item "Record Network Log for a Day" starts a Chromium net-log in the app's logs folder. It is capped at 100 MB and switches itself off after 24 hours, also across a restart.

## The last session

The app opens with its last state. The native side remembers the screen the window was on and reopens there. The screens keep their server reads and the last navigation view in their own IndexedDB, so the next launch shows them at once, before the server answers. Every restored read then refreshes from the server. Until fresh data replaces the saved copy on screen, the shell status says "Showing your last session", or that navigation is reconnecting. Writes still go to the server, so nothing changes while it cannot be reached.

A saved copy from another build of the screens is not used, because response shapes can change. When the person changes the server, the native side deletes the screens' IndexedDB and forgets the last screen, so one server's Tickets never show under another. That also drops any queued outgoing messages, which belong to the old server. The browser version does none of this.

## Mac behavior

The app uses the iPhone app’s blue bust on black, with macOS margins, rounded corners, and shadow. The signed bundle supplies the icon and the Panels name to macOS, including the Dock, Finder, About panel, and notifications. The signed, notarized DMG offers the standard drag to Applications. An app outside Applications offers to move there before normal startup. The desktop app is separate from the machine launcher, Panels TypeScript.app.

The app has the standard Mac menus. The window opens where it was last left, at the same size. Closing the window does not quit the app; a click on its Dock icon brings the window back.

The window is never narrower than 900px, so the phone layout never appears in it. On macOS it has no system title bar. Its one top row, 52px tall with no fill, is where it is dragged: macOS draws the traffic lights there, then comes a button that hides and shows the sidebar (also ⌃⌘S; it is not kept across a restart). While the sidebar is hidden, the button shows the Review count. Each page's own top row (where it lives, and its actions) is pinned on the same line and stays while the page scrolls. A row too narrow for its actions shortens its context line first, then folds its last actions into a "•••" menu. Ticket, Manager and Chief rows already have [their own menu](design.md#the-head-of-a-work-page), so they never gain a second one. The sidebar and the pages scroll under the row, behind a short fade. The preload marks the page `data-desktop-window`, and marks whether the window is inactive or in full screen; the screens draw all of this only when that mark is there, so a browser shows them as before. Other systems keep their own title bar, and the preload does not mark the page there.

## Links and the artifact viewer

The app has no tabs, so Panels keeps its own files inside the app. An artifact opens in the viewer, which covers the whole window, sidebar included, with the conversation at the bottom. Wider than a phone, in the app and the browser, the viewer fades in over the window as it stands and fades out to it, and nothing under it slides: the sidebar steps aside behind the fade. Opening waits up to 240ms for the file, then shows the viewer and fades the file in when it comes. Back, Forward, Refresh and a followed link keep the current file on screen for up to a second while the next one loads, then fade the next one in over it. A viewer opened from an open conversation covers it, and the conversation returns to rest behind the file. The viewer bar works like a small browser: Back and Forward over the pages the artifact moved to, the current page, Refresh, Open outside and Close. Command-[ and Command-Left go back, and Command-] and Command-Right go forward, except in a text field. Escape closes the viewer and ⌃⌘S brings the sidebar back, also after a click inside the artifact. Refresh reloads the artifact that was opened, not a page it moved to. A link to a Panels file that asks for a new window, or a Command-click on one, opens in the viewer too. The web app has the same viewer, but there a link that asks for a new tab still gets one, and the browser's own keys go back.

Outside web pages open in the default browser. That covers a link in a message and a link inside an artifact that would replace it, and Open outside sends the current page there too. App links, such as `slack:`, `zoommtg:` and `vscode:`, open their app directly when the person clicks one. The native side counts a click or key press in the window within the last second, so a page script that asks on its own gets nothing. It refuses links to files, network shares, remote access, program launchers and the browser's internals, such as `file:`, `smb:`, `rdp:` and `jnlp:`, because they can run something on the Mac. `desktop/src/link_routing.ts` holds the rule. A frame that navigates to such a scheme meets the same rule through Electron's permission to open outside. An outside page never loads in the app's window, which holds the bridge.

A link pop-up names what the link opens. It says where the link opens when it leaves Panels. It is for links that someone wrote: links in Markdown, such as messages, Ticket and Manager fields and Markdown files, and every link inside an artifact. Panels' own controls that are built as links, such as Open Chief or the Settings menu, get no pop-up. A new control gets one only when it opts in with `data-link-hover-on`. The sidebar destination icons opt in, because the pop-up is their name, and also show it on keyboard focus. A Panels file shows its own title, its kind and its Ticket or Manager. A Panels screen shows its name. An outside page shows its site and full address, but not its title, because a title needs a fetch of an address nobody chose to visit. An app link shows its scheme. The next link along shows at once, and a click, a key, a scroll or a move away hides it. The web app has the same pop-up. Touch alone does not open it. A chat's "Ticket created" line shows the Ticket's workspace card. `web/src/lib/linkHover.svelte.ts` holds the words.

## App updates

The native side uses electron-updater to download the newest stable desktop release quietly. It selects desktop release tags explicitly, so a server release cannot become an app update. macOS stages one update for each run of the app, and the update counts as ready only after macOS verifies it. A ready update installs when the app quits, or after the app remains without a window. A reopened window cancels that delay. A ready update also adds Restart to Update to the app menu. A failed check or download leaves the installed app usable.

The main process owns the restart dialog when new screens require a newer shell. New screens wait until the installed bridge meets their requirement. The dialog offers a restart only after a verified update meets that requirement. If the staged update is too old, the dialog offers a restart that installs it, and the relaunched app fetches the newer release. If no update can be ready, a dialog says so and offers Try Again. While the server waits for a newer app, the app checks again and repeats a dismissed dialog every few minutes. These actions stay native, so artifact pages gain no bridge action. An installed app without this behavior updates when it quits, so the server's refusal tells the reader to quit with Cmd+Q and open the app again.

Panels supports the publisher’s official desktop builds. The desktop workflow signs and notarizes the app independently of server publication. A release to main publishes its DMG, ZIP, and matching updater metadata on GitHub Releases. The ZIP remains the update package. Manual runs produce three signed builds for a private feed. The third declares the next bridge version. Manual runs publish no release. See the [private update proof](../ops/desktop/private-update-proof.md).

## Notifications

The native side holds a live stream to the server, `/api/notifications/desktop`, while the app runs, also with its window closed. Each event on it is one notification that the server's [notification rules](notifications.md) allowed, with the same words as on the other devices. The native side shows it through macOS, and a newer one for the same Ticket, Manager or Chief replaces the older one. A click brings the app forward and opens that place in the window, and opens the window if it was closed. When the app quits, the stream ends and the Mac gets no more notifications. The stream reconnects by itself after the server comes back, and it moves to the new server after "Change Server…". The switches in Settings are the server's, the same for every device. In the app, the device row says that the Mac gets the notifications, and macOS Settings control banners and sounds.

**Known limit: no replay.** The app shows only notifications that arrive while it is connected. A notification sent while the app is closed, the Mac sleeps, or the connection is down does not reach the Mac later. The browser and iPhone still get it.

## Artifacts and the bridge

Artifact HTML runs at the screens' own origin, so a script in an artifact can reach the bridge. The address read and `liveConnection` are available in the app and setup. The identity that `liveConnection` returns holds version facts, not authority, and an artifact's own requests already carry it. All calls that can change the server answer only a top-level page at `panels://setup`. A frame check alone does not protect them: an artifact can call `parent.panels` in the app’s top frame. The separate setup origin protects the calls. Setup serves only bundled files and never serves artifacts. New calls that act must preserve this boundary.

## Where the code lives

`desktop/` holds the app: `src/main.ts` (lifecycle, window, menus, links), `src/app_scheme.ts` (the scheme and the forward), `src/server_address.ts`, `src/last_session.ts`, `src/notifications.ts` (the stream and macOS notifications), `src/updates/` (native updates), `src/screens/` (verified copies and activation), `src/bridge.ts` (the bridge type), `web/src/desktop/` for setup, with the connection dialog in `web/src/components/ShellStatus.svelte`, and `web/src/components/desktopWindow/` with `web/src/lib/desktopWindow/` for the window's top row. The screens' side of the last session is `web/src/lib/savedSession.ts`. Its build packs the `web/` build. The checks in `tests/e2e/desktop/` drive the built app with Playwright under a virtual display against a test server, through `tests/e2e/desktop.config.ts`. The "Desktop app" workflow runs them.

_Last verified: 2026-11-30._
