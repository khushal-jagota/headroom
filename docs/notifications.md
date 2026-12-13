# Notifications

A notification is a phone or desktop push for a kind of attention the owner selected, sent at the moment that attention newly becomes true. Notifications exist so the owner can see when something needs attention while Panels is closed.

## What it is made of

- **Subjects.** Tickets, the Chief, Managers, and Panels itself (for the stall alarm). Preferences are per subject class: all Managers share one switch per kind,  A Chief preference never changes the matching Ticket preference.
- **Attention flags.** Each subject can have an unread message, an open question, or a failure. Tickets also track assignments and approvals. An available user stage stays assigned to the owner unless the Chief or a Manager holds its proposal for review. That handoff also stops queued assignment alerts. Only proposals that await the owner's decision trigger approval alerts.
- **Edges.** A flag flipping from false to true is an edge. Apart from the Panels alarms below, an edge is the only thing that can notify.
- **The policy.** One decision door that turns an edge into a push or drops it, according to the owner's preferences.
- **Devices.** Browsers use Web Push. The service worker checks links against the same destinations that the sender uses. Backup failures, update failures and stalls without a single Ticket keep their warning text and open Panels home. The iPhone app uses APNs. The [desktop app](#desktop-app) uses a live stream.
- **Panels alarms.** Panels itself is a subject with two switches, Stalled work and Backup failed. The stall watchdog unit sends the first when work stops moving or the server's stall checker stops. A backup sends the second when its copy of the database fails SQLite's integrity check, in the nightly backup or the update snapshot. Both run outside the server, so they have no edge and do not pass the policy, but each reads its switch. Each also messages the Chief, when the server is up. See [Executor](executor.md) for the watchdog and [Backups](backups.md).
- **The settings section.** Notifications is a section of Settings. It renders the server's catalogue of choices and does not keep its own list.

```
 apply() change list ──► attention observer ─┐
 conversation event ──► conversation attention ┤
                                               ▼
                attention flag rises ──► edge (same transaction)
                                               │
                         commit ──► attention signal ──► delivery pass
                                               │
                                               ▼
                     policy (preferences) ──► drop
                                │
                                ▼
                  one delivery per enabled device ──► Web Push ──► service worker
                                │                  └──► APNs ──► iPhone app
                                └──► each open desktop stream ──► Mac app
```

## How it works

The writer records the flag and the edge in the same transaction as the change that caused them. A Ticket's flags follow the change list of the Ticket core: after each change through `apply()`, the attention observer works out the flags of every Ticket that the change named, with one rule. The start-up reconciliation uses the same rule. A conversation event updates the flags of its Ticket, Manager or Chief by the same rule.

A background pass later turns edges into deliveries, so several commits stay distinct even when one pass sends them. The pass wakes only after a commit that changed a flag, a Review skip, or a phone's Live Activity report, because only those can make a push due. A rolled-back write wakes nothing. A timer runs the pass every minute for retries. Each device gets its own delivery, retried with backoff. Deleting a Ticket or Manager deletes its notification rows in the same transaction, so the pass never scans for orphans. Start removes any left from before that rule. An expired subscription disables that device. Before each send, Panels checks that the attention is still current and fresh. Stale deliveries expire without clearing the attention that they describe.

[Ticket rules](tickets.md) govern task alerts and queued delivery. Done and backlogged Tickets have no tasks. A blocker suspends assignment and approval. Open requests still qualify unless the Ticket's Manager is settled. Message and failure alerts still report events.

A conversation's flags come from its whole history of events. Panels keeps each conversation's current answer, with the last event it covers, and writes it in the same transaction as each new event. A start reads that kept answer and applies only the newer events, so the start does not grow with history. A kept answer made under older rules, or one that no longer fits its conversation, is computed again from the history. After each start, a background pass also replays every conversation and compares. A difference is corrected and logged.

The flags are separate because the events are separate. Held as one flag, a message and an ask that arrived second would raise no edge and reach nobody. Questions and permission requests expire with their turn. A pending key request still needs an answer after the turn ends.

A message push names its sender and shows a short plain-text preview. An approval push names the Ticket and the stage that waits. Both native and browser push use these words. Text limits preserve complete visible characters. The source write saves this context with its edge, so later messages or stage changes do not replace it. If context creation fails, the core write still commits and the alert uses generic text. A push also carries a link and one replacement tag per subject. A newer push replaces the older one on the device. The link opens the Ticket, Chief, or Manager it is about.

The browser and iPhone Settings change the same preferences. A failed save keeps the confirmed value and shows an error. A preference change affects future edges and does not replay the past.

Panels can be installed from the browser. Pushes need HTTPS outside localhost, and on iPhone or iPad they work from the installed Home Screen app. The service worker only handles pushes. It does not cache the app, and there is no offline copy.

## Decisions that shape it

- Only edges notify, apart from the Panels alarms. A flag that stays true does not keep pushing, and a correction never pushes.
- Every push passes the one policy door. Sources never call delivery. Delivery checks the retained attention flags.
- Push providers and the lock screen receive the bounded message preview. The full transcript, prompt, attachment contents, and text of asks stay in Panels. System notification preview controls determine what the locked device displays.
- Preferences are by class, not by item, so a new Manager needs no setup.

## Code

- `server/notifications/`: flags and edges (`attention.ts`), the policy (`logic/policy.ts`), deliveries, preferences, Web Push, APNs, the Live Activity (`live_activity.ts`), and the desktop streams (`desktop_streams.ts`).
- `ios/PanelsLiveActivity/`: the widget extension that draws the Lock Screen card and the Island.
- `server/notifications/service-worker.js`: the browser service worker.
- `web/src/components/settings/NotificationSettings.svelte`: the settings section.

_Last verified: 2026-12-06._


## Desktop app

The desktop app holds one live stream, `GET /api/notifications/desktop`, while it runs. Only the owner can open it. After the delivery pass decides an edge, every open stream gets the same title, preview, link and tag that the other paths get, if the attention is still current and fresh. The app's native side shows it through macOS, and a click opens the link in the app. Nothing is stored or retried for the desktop: a notification decided while no app is connected reaches the other devices only. See [The desktop app](desktop.md).

## Native iOS push

The native app uses Apple Push Notification service (APNs). Press and hold a message notification to reply after device authentication. The app saves that reply in its ordinary outbox, addressed to the original conversation. The outbox sends it again with the same identity until the server answers. The action can launch the app in the background without an extension. The system permits one bounded delivery attempt, and pending work resumes when the app next opens. The browser keeps its
existing Web Push path. Each path records delivery separately for the same attention
edge and notification preference. Native retries stop after five minutes or five attempts.
Native push for other homes is deferred. The stock app does not require the owner to provision Apple credentials.

## Review Live Activity

The iPhone shows the Review cards that wait for Khushal on the Lock Screen and in the Dynamic Island. It uses the words of the Review summary, for example `3 to review.` and `2 new, 1 skipped.`, or `1 skipped.` and `Nothing new.` A tap opens Review. The server counts each card as Review does: a Ticket's proposal, each unread run and its ask are separate cards. A card is skipped while the shared Review skip for its Ticket or conversation holds it and it shows nothing newer. A skip on any device updates the activity once the skip reaches the server. A skip that waits on the phone shows after it is sent. Old app builds read only the total and show it as `3 to review.`

The server starts an activity only when Review has work and the phone reports that no earlier activity remains. It ends the activity when Review is empty. Before a replacement, it ends the old activity and waits for the phone to report removal. If the phone cannot report, the replacement waits. Old app builds receive no new activity until the new build reports. An unavailable Review queue causes no push.

The phone keeps the newest start generation and dismisses older activities. Ordered phone reports and guarded push results preserve newer state when tokens or network responses arrive late. Missing tokens and timeouts do not authorize another start. APNs acceptance does not prove delivery to the phone.

Apple requires an alert for each start. The start alert has no sound. iOS can show an alert or expanded activity, subject to presentation and settings. Successful replacements while work waits can produce about three or four start alerts per day. Dismissals and later restarts can add more, so there is no fixed daily maximum. No start means no start alert. Updates and ends carry no alert.

The server retains bounded, token-free history of push attempts and phone inventories. Authenticated owner access can inspect this history to distinguish APNs outcomes from phone reports.

## Publisher configuration for iOS push

The native bundle `com.khushaljagota.panels` has Push Notifications enabled under
Blue Door Labs. Release signing requests production APNs.

The publisher’s live service reads these settings from `~/.config/panels/panels-live.env`.
Its launcher passes them to the server:

- `PLAN_APNS_KEY_PATH`: the private `.p8` key file, outside source control.
- `PLAN_APNS_KEY_ID`: the Apple key ID.
- `PLAN_APNS_TEAM_ID`: the Apple developer team ID.
- `PLAN_APNS_BUNDLE_IDS`: the allowed bundle IDs, separated by commas.

Use a canonical HTTPS origin and the configured Tailscale ingress. Device registration
requires the owner identity from that ingress. A token or client identity header is not
a login. `PUT /api/notifications/apns/devices` registers the device token, bundle ID, and
`development` or `production` environment. `DELETE` revokes the same registration even
after the operator removes the key. Tokens never appear in adapter logs.

For TestFlight, use an Apple developer membership, an App Store Connect app with the
matching bundle ID, push capability, and the production APNs environment. Release builds for physical iPhones enable server registration by default.
Debug and Simulator builds keep it disabled unless explicitly enabled.
The `.p8` key stays on the server. It does not belong in the app or its build inputs.
See [the native setup guide](../ios/NOTIFICATIONS.md) for private key setup, app settings, and the physical delivery check.

For the publisher’s native push check, deploy the server and install the signed TestFlight build separately.
Check native reads, an explicit owner action, foreground refresh, and conversation output.
Enable notifications, then trigger a permitted attention edge while the app is closed.
Check lock-screen delivery and the destination after a tap. A simulator injection does
not prove Apple delivery, signing, provisioning, or trusted access from the phone.
These physical-device checks need the owner and configured Apple credentials.
