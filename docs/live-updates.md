# Live screens

An open Panels screen moves when the record moves, without a manual refresh. This page covers how the browser and the phone read, how they write, how they learn about changes, and what a busy mark means. The server never pushes a copy of the changed data inside the wake-up. It says only that something was written, and each screen re-reads what it shows.

## What it is made of

Three channels bring data to the screen, and the live ones share one WebSocket. Each one fits a different shape of data.

- **Ordinary reads.** Ticket pages, settings, the server-owned Review queue (`/api/review/queue`), and Chief and Manager pages. The app asks for a body and keeps it in a cache. A body and its revision enter the cache together, from one read.
- **The navigation index.** The rail, Review badge count (`counts.review`), attention marks, and masthead signals are a derived index with its own feed. Each write updates the affected records. A Manager recap leaves child Tickets alone. A Ticket decision keeps the counts unless membership changes. A start updates only what changed while the server was down. It builds the index again from nothing only when the navigation code or the database schema changed. The app requests the scope that it shows and follows the snapshots and changes for it. The sidebar asks for Ticket rows from every Manager on the rail, so offscreen cards retain their rows. Each Ticket goes out with its group and flags, which the server decides from the Ticket and its conversation in the same read. Screens show them as sent. When the live link drops, a screen keeps the last group that the server sent.
- **The conversation tail.** Each open conversation pane has its own feed of the running turn's text and new rows.

Two things tell the ordinary reads that the record moved.

- **The change signal.** Every ordinary database commit announces that something was written. The announcement names no record and carries no data.
- **The revision check.** The app asks the server for the revisions of the bodies on screen, and reads only the bodies whose revision moved. Each domain registers its revisions. A read with no registered revision is read again on each check. A read that cannot have a revision says why beside its query in `web/src/lib/queryCatalogue.ts`. The machine list, the executor health and the update status are such reads: each is built from a service's own state, which a revision cannot read inside the check.

```
 commit ──► change signal ──► revision check ──► read the changed bodies
   │
   ├──────► navigation feed ──► rail, Review, marks
   │
 running turn ──► conversation tail ──► open pane
```

## The rules

These rules hold for all three channels.

1. **A write ends when the server answers.** A busy mark means that the server did not answer yet, and nothing else. When the answer arrives, the control is free.
2. **The browser checks ordinary reads immediately after a write.** A send or a confirmed read of a new message also covers any pending check. The sidebar clears the unread dot as soon as the receipt covers the latest message. A control that needs a fresh read waits only briefly. A page editor takes its next revision from the save response.
3. **Ordinary reads have one refresh path.** An own write, the change signal, a reconnect and a return to the tab all run the revision check. No code refreshes everything.
4. **Every request has a time limit.** A read that passes its limit shows its error line above the data that the screen already has. A write that passes its limit says that the server did not answer. That is not a refusal, because the server can still save the write, and the check that follows shows what happened.
5. **A failure stays where it is.** One slow or failed read affects only the part of the screen that shows it. It cannot hold a control, stop the revision check, or make the page read everything again.

## How it behaves

The browser combines bursts of changes and shares reads across the visible screen. The conversation pane reads its record on open and reconnect. The live feed supplies new rows. Changes to the queue, turn, asks or machine presence can require details from the record.

The server announces machine presence changes. A screen polls only while an update or a move can progress without such a signal. A hidden tab checks revisions when it returns.

A socket drop changes nothing on screen for five seconds. After that, the sidebar shows "Can't reach Panels", or "This device is offline" when the operating system reports no network, until the socket returns. The page stays as it was: what is open stays open. A read that gets no answer, or none in time, leaves the data on screen without an error line. A send or a button press in the first seconds waits for the socket. Once the sign shows, it does not go: the words stay in the box with "Not sent: can't reach Panels." or the card says "Not done". Nothing is sent again by itself. The browser reopens the socket, checks revisions, reads again every body whose last read failed, and asks for the connection log. The navigation and conversation indicators report individual feed failures while the socket stays live. Drafts and outgoing messages survive a refresh.

Model pickers follow revisions of their saved source facts for the selected machine. A revision check calls no machine. A picker body and its revision come from the same saved state, so its own read cannot cause repeated refreshes. [Usage](usage.md) describes discovery and explicit Refresh.

After a burst of writes, the server checks the navigation index once for all open sidebars. A periodic check covers missed signals. The conversation tail sends text immediately.

The server counts open live streams for each declared client identity, and counts open live sockets the same way, one for each socket. An unusually high count produces one warning with totals by route. The warning resets after the count falls. This diagnostic does not refuse or end streams.

Each live stream also leaves one record when it closes: the route, the client kind and device, when it opened and closed, the bytes written, the time since the last write, and who closed it. The closer is the peer (including a reset), the server's own shutdown, a write error, or the route itself when it ended the stream. A live socket writes the same record. It adds the WebSocket close code and the last sequence number that the server sent. The server prints one `stream_close` journal line and stores the record in the metrics store for 30 days. `panels connection records` reads them back with the events that clients report to `POST /api/client-events`, so a drop at a given minute has a recorded cause. See [Diagnostics](vps.md).

The page keeps a small log of why its live socket ended: the time, the reason (a close, silence or a skipped sequence number), the WebSocket close code, the last sequence number that arrived, how long it was open, whether the browser was online, whether the page was visible, and how late a 1 s timer ran (a late timer shows sleep). The desktop app cannot see why Chromium closed a page socket, for example `ERR_NETWORK_CHANGED`, so the close code, the online flag and the timer drift carry the explanation. The probe that a lost stream starts adds its round-trip time. The log lives in local storage and holds the newest 200 events. When the socket is ready, the page sends the log to the server in one background batch at `POST /api/client-events`, and nothing on screen waits for it. A refused or failed send keeps the events for the next return.

A few writers commit quietly on purpose: skill history, conversation-only rows, and machine receipts for transient output. The conversation tail delivers that output after acceptance. Shared conversation effects retain the global change signal.

Deployment status and the "this app is older than the server" prompt ride the same wake, then make a small status read. See [Deployment](deployment.md).

The phone follows the same rules, with one known gap: a Ticket action there still waits for a few shell reads before its busy mark ends. It publishes successful reads before replaceable disk writes, and a cache failure does not replace a durable-save error. It saves an outgoing message on the device first and sends it from there, so a send never waits for the network.

## The live socket

One authenticated WebSocket carries the change signal, navigation and both conversation feeds. Each server frame has a sequence number. If both sides agree to compression, each direction can reuse earlier frames on that connection.

The browser and desktop app can use the same socket for text prompts in open conversations, read receipts, conversation records and screen checks. The server runs the usual routes and permission checks. Each answer names its request. First sends, files and requests too large for the socket use HTTP. If the socket drops or stays silent, HTTP takes over an identified text send. Both requests use the same message ID and share one receipt.

The server checks current revisions, machine status, update status, artifact summaries and composer commands. If a report matches the copy on the page, the server confirms the match without another copy. A new connection starts fresh. Sidebar updates also reuse unchanged lists on the page.

Each browser subscription starts with full conversation status. Later frames carry only the fields that changed. Other clients still receive full status.

Why: macOS Chromium closes every HTTP/2 connection when a network interface address changes, and four open streams then die together. A WebSocket runs on its own HTTP/1.1 connection through `tailscale serve` and survived the same event in the Mac 1 proof.

- **One owner in the page.** `web/src/lib/liveSocket.ts` opens the socket, says hello, checks the sequence, watches for silence and routes each frame to its subscriber. In a browser the page uses its own origin. In the desktop app the page asks the native side for the server address and the app's identity (bridge 3), because a socket cannot pass through the `panels://` relay. The same module owns whether Panels is connected, and every screen reads its one status. After a drop, each subscriber is told that the socket dropped and subscribes again at once. The subscribe goes out when the next socket is ready, so the reopen timer is the only wait. A feed that the server refuses or ends asks again after 1.5 seconds.
- **Admission.** The Tailscale login at the upgrade is the gate. A present Origin must be the web origin or `panels://app`. A socket with no Origin is a native client. The first frame declares the client's identity in the `X-Panels-Client` shape, because a browser cannot set that header. The identity is a version declaration and gives no authority. The ready frame says whether the socket accepts requests. Only browser and desktop connections with a verified origin can use them.
- **Three named closes.** "Update needed" (the existing minimum desktop bridge or iPhone build), "server restarting" and "bad first frame". Every other close is a drop. On "update needed" the page shows the existing update prompt and does not reopen the socket. Every other close shows the card and reopens it.
- **Feeds.** Every socket receives the change signal after its ready frame. A client opens a navigation view or a conversation tail with a subscribe frame that carries its query parameters, and ends it with an unsubscribe frame. A subscription that fails ends by itself with the status that the old route would send, and the socket stays open.
- **Scope changes.** A click changes the navigation scope, often twice. The page sends a rescope frame with the new view on its open navigation subscription. The server answers with a `rescope` frame: the rows and windows that the page does not hold, the rows to drop, and the order of all windows. A rescope that fails ends the subscription with the status that a subscribe would get, and the page subscribes again. If a navigation scope has no response within 15 seconds, the page reads a snapshot and opens a fresh navigation subscription. The browser sends the scope in the request body, so large sidebars do not exceed URL limits. This read stays available while an update pauses writes. Other feeds keep the same socket. Only a navigation subscription accepts a rescope. The iPhone app does not send it yet, so it still opens a new subscription for each scope and receives a full snapshot.
- **Sequence.** One counter for each socket, starting at 1. A skipped number means a drop. It is not a resume cursor.
- **After a drop.** Each subscription returns after a drop. The conversation tails resume from their own cursors. The change signal and navigation start fresh, and the client runs its revision check. The server adds no replay.
- **After Mac wake.** The workspace opens a fresh socket when the desktop bridge reports wake. If the old socket was ready, the card appears as soon as the workspace retires it. For up to eight seconds after wake, failed attempts use a one-second retry and unready attempts get a two-second deadline. If the network returns, the workspace starts an attempt at once or keeps one that already started after the return. The new ready frame clears the card and ends the faster retry period.
- **Silence.** The server sends a heartbeat frame every 15 seconds and pings clients that it cannot hear. Clients send no pings. A socket that falls too far behind is closed as a drop.
- **The desktop notification stream stays outside the socket on purpose.** It runs in the desktop main process over Node's own `fetch`, which did not drop in any test. Moving it would change the native side for no measured problem.

## What does not move by itself

The cache limits inactive responses. When a phone screen opens, it checks saved versions in a batch. It reads bodies with changed or unknown versions. Active headlines and page readings refresh at midnight. A late response triggers another read. Repeated late responses slow retries until the data catches up. A direct file write has no database revision. Each change check reads the open folders or, when Artifacts is closed, the root summary. The page counts files separately on selection, when Artifacts reopens and when a visible folder changes. For a very large tree, the heading shows a lower bound with a plus sign after 32,768 entries or 2,048 folders. Each artifact list request reads one folder, so its cost follows that folder and not the whole Ticket folder. A folder sorts by its own modified time. The folder's revision changes when an entry in that folder changes.

## Decisions that shape it

- The signal carries no payload. A screen always shows what a fresh read returned, never a guess built from an event.
- No domain code calls a wake. The database connection announces its own commits, so a new writer cannot forget to.
- The signal is best-effort. The database and periodic loops remain the answer, so a missed announcement delays an update and never loses a write.
- No write lists the reads that it affects. A hand-kept list of that kind was removed because it could not be kept correct. The revision check finds what changed.
- All ordinary browser writes go through one door, so the rules for a write are stated once.
- Message text comes from the conversation when a card or pane opens. The index stays small enough to keep honest without loading every conversation.
- The browser uses server messages directly. TypeScript describes those messages during development without runtime description tables.
- The Ticket screen displays loaded detail and Worker configuration. The server decides whether saves and approvals are valid.

## Code

- `server/core/changes/`: the signal. `server/core/database/`: the writer that announces commits, and the silent commit.
- `server/resource_versions/`: the revisions that the check reads.
- `server/navigation/`: the navigation index and its feed.
- `server/live_updates/`: the socket, its contract, and the frame types that the feeds share.
- `web/src/lib/mutate.ts`: the browser's write door.
- `web/src/lib/liveSocket.ts`: the browser's one socket and its connection status. `web/src/lib/changeStream.ts` and `web/src/lib/resourceVersions/`: the change signal and the revision check.
- `web/src/lib/clientIdentity.ts` and `web/src/lib/requestLimit/`: the browser's fetch boundary and its time limits.
- `ios/Panels/Core/Networking/LiveSocket.swift`: the phone's one socket, the same rules in Swift. A stream ends with an error on a drop, and its owner (`ResourceOwner`, `AppStore`, the conversation tail) reopens it.
- `ios/Panels/Core/Networking/ResourceOwner.swift`: the phone's ordinary resources, active demand, and revision admission.
- `web/src/lib/conversation/view/`: the conversation tail reader.


An owner update or a server move pauses the whole app. The server's update status owns the pause. A refused write also pauses the app until the next status read, and the status polls while the app is paused. The pause remains until the server admits writes and compatible screens open. A write that the server explicitly refuses before admission retains its input through screen replacement. Only identified text sends can switch transports after dispatch. Conversation drafts keep their own storage. Other edited text remains readable after replacement for review, rather than a synthetic edit that can trigger an unintended save. Desktop recovery belongs to the native shell, so failed screens cannot hide its retry action.

_Last verified: 2026-12-15._
