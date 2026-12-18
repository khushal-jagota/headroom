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

The server names the digest of its installed screens and serves that exact copy. The app checks the digest and every file before use. It also prefetches the admitted waiting release, but activates it only after the server runs that release and the installed bridge meets its requirement. The window reloads without an app restart. A check every 15 seconds reads the server's metadata once. It reads again only after a download, and once more to confirm before it replaces the active copy. The app scheme uses `cache-control: no-store` so Chromium cannot mix files from different copies.

The app keeps the current and previous copies, plus the bundled baseline. If new screens fail to start, the app rejects that copy and returns to the previous copy or baseline. The native menu can retry a rejected copy through the same verification and bridge gate. The baseline also supports first setup without a network connection. Old copies are removed after they are no longer needed. An older server gets a shell-owned “This server needs an update” page. Its update press uses the server API.

After startup, the app records a workspace failure in its local log and reopens the last screen once with the same copy. If the renderer stops, the app uses a new one. If the workspace fails to open or fails again soon after it opens, the app waits for Try again.

Screen trust stays with the selected server and its connection, as for the owner’s record and API access. A signed manifest is a later step if the native bridge gains more power. No release on GitHub is needed for screen delivery.

## The server address

First launch uses a step-by-step assistant that asks where the server lives: on this Mac or on another machine. The app never connects to a local server without that choice. The local path offers the default loopback address. The remote path asks for a Tailscale HTTPS address. Both paths ask whether Panels is installed, then offer a connection or the complete installation and first-setup guide, which ships offline from `ops/mac-home/installation.md`. Copy the official install command from the assistant and run it on the chosen machine. Remote access requires Tailscale. The app does not install or run a server.

The app checks the address before it stores it. HTTP works only on loopback. Remote addresses require HTTPS. An address cannot contain credentials, a path, a query, or a fragment. "Change Server…" opens the same flow, with Cancel to return to the current server.

Setup uses the same Svelte build at `panels://setup`, a separate origin with no forwarding of `/api` or `/files`. Its entry does not start the workspace or server queries. Only this origin can change the server through the bridge. When the workspace cannot reach the server, the sidebar shows a compact warning. Its information dialog offers the saved address, retry, and a link to setup. A red dot on the sidebar button signals the warning when the sidebar is hidden. The last session stays visible. The existing change stream restores fresh data after recovery.

## The connection log

The native side keeps its own short log of why the connection dropped, because only it sees two things: the Chromium error that ended a screen request (for example `ERR_NETWORK_CHANGED`, which a change of the Mac's network causes under a live HTTP/2 stream), and the Mac's sleep, wake and screen lock. Chromium reports that error for the whole request, not to the forward, so the log listens to the app scheme's failed requests as well as to a failed forward. The log is a file of up to 200 events in the app's data folder. It goes to the server in one background batch at `POST /api/client-events`, with the app's identity, and a failed send waits for the next try. The menu item "Record Network Log for a Day" starts a Chromium net-log in the app's logs folder. It is capped at 100 MB and switches itself off after 24 hours, also across a restart.

The native side also sends the wake time to the workspace through the preload bridge. The workspace uses this signal to [reconnect its live socket](live-updates.md#the-live-socket). Older shells still use the ordinary reconnect path.

## The last session

The app opens with its last state. The native side remembers the screen the window was on and reopens there. The screens keep their server reads and the last navigation view in their own IndexedDB, so the next launch shows them at once, before the server answers. Every restored read then refreshes from the server. Until fresh data replaces the saved copy on screen, the shell status says "Showing your last session", or that navigation is reconnecting. Writes still go to the server, so nothing changes while it cannot be reached.

A saved copy from another build of the screens is not used, because response shapes can change. When the person changes the server, the native side deletes the screens' IndexedDB and forgets the last screen, so one server's Tickets never show under another. That also drops any queued outgoing messages, which belong to the old server. The browser version does none of this.

## Mac behavior

The app uses the same Panels app icon as the iPhone and the web. `scripts/app-icons/make_app_icons.py` makes every icon file from one master picture in that folder. For the Mac it compiles the square picture as an Icon Composer file with Apple's actool, so macOS 26 and later cut the rounded shape themselves at every size. An icon that came only as a pre-shaped icns got a grey plate at 16 and 32 px. The compiled catalog also holds flat images for earlier macOS, and actool writes a fallback icns. The signed bundle supplies the icon and the Panels name to macOS, including the Dock, Finder, About panel, and notifications. The signed, notarized DMG offers the standard drag to Applications. An app outside Applications offers to move there before normal startup. The desktop app is separate from the machine launcher, Panels TypeScript.app.

The signed app and its Electron helpers include the Audio Input entitlement. With permission from macOS, the composer records speech for the server to transcribe into the draft. If the microphone cannot start, the composer shows the error below the editable draft.

The app has the standard Mac menus. The window opens where it was last left, at the same size. The app stays open after its window closes. A Dock click or a second launch brings the window back.

The window is never narrower than 900px, so the phone layout never appears in it. It shows the same [Stage](design.md#the-stage) as a browser. On macOS, the window uses a custom top row. macOS draws the traffic lights in the sidebar's top card (`trafficLightPosition` in `src/main.ts`). The sidebar button moves right to make room for them. A single strip across the top of the workspace is the window's only drag area. It covers the page's top line, and controls opt out with `no-drag`. The sidebar button also answers ⌃⌘S; its choice is not kept across a restart. The preload marks the page `data-desktop-window`, and marks whether the window is inactive or in full screen; in full screen macOS hides the lights, and the sidebar button returns to the card's left edge. Other systems keep their own title bar, and the preload does not mark the page there.

## Links and the artifact viewer

On wide screens, files and [published app previews](previews.md) open in the right pane on the web and desktop. The sidebar stays as the reader left it. The viewer takes the top row. Back and Forward move through the viewer. Refresh reloads the original page. Close or Escape returns to the page underneath.

The conversation, reply or proposal controls stay below the viewer. Hide the sidebar to fill the window below the toolbar. Show it again to return to the same page and draft. The desktop app keeps previews at the connected server's address, separate from the desktop bridge. The viewer uses that server's page to follow the preview's history and keys.

The desktop app opens links to the connected server's main page in the app and uses the part after `#` to select the screen. Other server paths that leave the viewer open in the default browser. Outside web pages also open in the browser, and Open outside sends the current page there. App links, such as `slack:`, `zoommtg:` and `vscode:`, open their app directly when the person clicks one. The native side counts a click or key press in the window within the last second, so a page script that asks on its own gets nothing. It refuses links to files, network shares, remote access, program launchers and the browser's internals, such as `file:`, `smb:`, `rdp:` and `jnlp:`, because they can run something on the Mac. `desktop/src/link_routing.ts` holds the rule. A frame that navigates to such a scheme meets the same rule through Electron's permission to open outside. An outside page never loads in the app's window, which holds the bridge.

A link pop-up names what the link opens. It says where the link opens when it leaves Panels. It is for links that someone wrote: links in Markdown, such as messages, Ticket and Manager fields and Markdown files, and every link inside an artifact. Panels' own controls that are built as links, such as Open Chief or the Settings menu, get no pop-up. A new control gets one only when it opts in with `data-link-hover-on`. The sidebar's place icons show their name and key in the [shortcut tooltip](design.md#keys) instead. A Panels file shows its own title, its kind and its Ticket or Manager. A Panels screen shows its name. An outside page shows its site and full address, but not its title, because a title needs a fetch of an address nobody chose to visit. An app link shows its scheme. The next link along shows at once, and a click, a key, a scroll or a move away hides it. The web app has the same pop-up. Touch alone does not open it. A chat's "Ticket created" line shows the Ticket's workspace card. `web/src/lib/linkHover.svelte.ts` holds the words.

## App updates

The Mac app checks the desktop release feed in the background. It checks again while a verified ZIP waits. It checks the ZIP checksum, the bundle version, and the same signing requirement as the running app. A newer ZIP replaces the waiting ZIP after those checks pass. The app gives macOS the exact verified ZIP only when it is ready to install.

Check for Updates in the Mac menu, the sidebar and the bundled server update page open the same screen. When it opens from the workspace, the app keeps a still picture of the window, and the screen asks for confirmation over that picture. Try again on the sidebar card opens the same screen, which retries the failed server update after the confirmation. It checks the Mac release feed and reads the configured server’s update status. It names each failed check and keeps any offer visible. It shows “No update available” only when all required checks succeed and find no update.

Before confirmation, Try again repeats a failed Mac check. If it finds an update, the app asks for confirmation before it installs anything.

One confirmation covers the server, its selected machines and the Mac. The app saves that choice for this server before the first request. Only one app process can own the update. After a quit, the bundled Update page covers the whole window and shows the saved step before the server answers, or “Waiting for the server” when the step needs the server. If the page does not respond within two seconds, the app shows the window and resumes the update anyway. The app checks the same attempt and keeps the cover through the selected machines and Mac install. A failure stays visible with its recovery actions. An expired confirmation or a different server build releases the workspace. A server retry resumes only if the same failed attempt still needs it.

A press on the iPhone or in a browser is the same confirmation. The server records it on the attempt, with the device that pressed, an expiry one day later, the selected machines and the bridge that the release needs. The Mac app reads the update status every 15 seconds and after a wake, so it also sees a confirmation that arrived while it could not reach the server. It takes each confirmed attempt once per server, without a second press or install request. It waits until the server admits writes and each selected machine reached its build. While it waits, the workspace shows the server update as a browser does. Then the app checks the Mac feed. With no newer Mac release, it shows nothing and does not restart. With one, it takes the window and runs the Mac part as if it had been pressed here. It ignores an attempt without a confirmation, an expired or failed one, one that a newer server build replaced, and one that it already ran. A newer confirmation replaces a failed run.

Before the Mac app takes over the window, the screens pause edits and save them. Session storage does not survive a restart, so the screens also copy their drafts, unsent messages, saved fields and the keys of saved writes and attachments to the app's IndexedDB. The copy holds no passwords or credential fields. The next screens read it once at startup and delete it. A reload without a restart discards it. If the save fails, the workspace stays open, and the app asks to try again before it updates.

In the Mac app, Update always goes to the bundled update page. If the bridge call fails, the sidebar card says so, and pressing Update again asks the bridge again. It never falls back to the web install, which would leave the Mac app behind. Browsers keep the web install.

When the server and machines finish, the app checks the Mac feed again. It installs a verified release even if the release appeared after confirmation. After restart, it checks the installed version. The workspace then opens on “Updated” with the Mac app version, and hands back after a moment. A Mac retry leaves the server and machines alone.

The app checks for Mac releases at startup and every six hours when it has no offer. An idle app can install a ready update at quit or after ten continuous minutes without a window. These paths wait while a confirmed run is active. If newer screens require a newer bridge, the native side offers a restart only when the verified build meets that requirement.

A Mac app on 0.0.3816 or earlier does not read update status, so it never takes a confirmation from another device. Its first update to a release with this change needs one press on the Mac itself. A press on the iPhone or in a browser does not update it. Save your work first, then choose Check for Updates… in the Panels menu and confirm. The app installs the latest verified release and restarts. That restart can lose unsaved edits, because the older app does not keep them. After that first update, a press on any device covers the Mac app.

The desktop workflow signs and notarizes the app independently of server publication. A release to main publishes its DMG, ZIP, and updater metadata on GitHub Releases. Manual runs produce private proof builds. See the [private update proof](../ops/desktop/private-update-proof.md).

## Notifications

The native side holds a live stream to the server, `/api/notifications/desktop`, while the app runs, also with its window closed. Each event on it is one notification that the server's [notification rules](notifications.md) allowed, with the same words as on the other devices. The native side shows it through macOS, and a newer one for the same Ticket, Manager or Chief replaces the older one. A click brings the app forward and opens that place in the window, and opens the window if it was closed. When the app quits, the stream ends and the Mac gets no more notifications. The stream reconnects by itself after the server comes back, and it moves to the new server after "Change Server…". The switches in Settings are the server's, the same for every device. In the app, the device row says that the Mac gets the notifications, and macOS Settings control banners and sounds.

**Known limit: no replay.** The app shows only notifications that arrive while it is connected. A notification sent while the app is closed, the Mac sleeps, or the connection is down does not reach the Mac later. The browser and iPhone still get it.

## Artifacts and the bridge

Artifact HTML runs at the screens' own origin, so a script in an artifact can reach the bridge. The address read and `liveConnection` are available in the app and setup. The identity that `liveConnection` returns holds version facts, not authority, and an artifact's own requests already carry it. All calls that can change the server answer only a top-level page at `panels://setup`. A frame check alone does not protect them: an artifact can call `parent.panels` in the app’s top frame. The separate setup origin protects the calls. The bundled Update page uses its own top-level origin, with no server or artifact content. That page alone can confirm or retry a native update.

## Where the code lives

`desktop/` holds the app: `src/main.ts` (lifecycle, window, menus, links), `src/app_scheme.ts` (the scheme and the forward), `src/server_address.ts`, `src/last_session.ts`, `src/notifications.ts` (the stream and macOS notifications), `src/updates/` (native updates), `src/screens/` (verified copies and activation), `src/bridge.ts` (the bridge type), `web/src/desktop/` for setup, with the connection dialog in `web/src/components/ShellStatus.svelte`, and `web/src/components/stage/` with `web/src/lib/stage/` for the Stage frame the window shows. The screens' side of the last session is `web/src/lib/savedSession.ts`. Its build packs the `web/` build. The checks in `tests/e2e/desktop/` drive the built app with Playwright under a virtual display against a test server, through `tests/e2e/desktop.config.ts`. The "Desktop app" workflow runs them.

_Last verified: 2026-12-14._
