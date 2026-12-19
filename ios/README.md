# Panels for iOS

Panels for iPhone requires iOS 18 or later. Connect your device to Tailscale.
On first launch, enter your home's HTTPS address from Tailscale Serve.
The app keeps that address for later launches.
To change the address, open Settings from the Sidebar.
If your earlier app used a built-in address, enter that same address to reconnect.

`scripts/app-icons/make_app_icons.py` makes the app icon, with dark and tinted
versions when the art allows, from a master picture in that folder,
together with the Mac and web icons and the update-flow picture. The 1024×1024
PNGs live in `Panels/Assets.xcassets/AppIcon.appiconset`; `project.yml` selects
`AppIcon` for the Panels target.

Review opens on its summary once the app has a home address. There is no tab bar. The destinations are Review,
Chief, each Manager and Settings. Only the current destination is on screen and
mounted, in its own navigation stack. The shell keeps each destination's page path,
so you can return to the page you left, for example after a notification opens another
page. A tap on Sidebar Review clears Review’s page path and opens the summary, even when a card is on screen. Select Review new or Review skipped to start a pass. Ordinary Back from a page or artifact still returns to its card.
Drafts survive every switch because they are saved per owner and reload
when a page mounts. Scroll position and a view's in-memory state do not.

A slide-over Sidebar replaces the tab bar; see [Sidebar](#sidebar). Every page uses
the native navigation bar: the Sidebar button on a root page, the system back button
and edge swipe on a pushed page. Page menus are bar items. The shared `AppRoute`
describes every pushed page, and every destination has a separate source file.

The existing full ticket API supplies ticket detail. On 2026-10-22, the lighter
`/api/tickets/{id}/workspace` endpoint returned HTTP 500 for the sampled tickets;
`/api/tickets?detail=full&id=…` succeeded. This adapter deliberately uses that
working endpoint rather than inventing a new backend route. Its saved `workflow`
supplies Ticket and Review controls, stage names and approval gates. The nullable
`worker_type` identifies the creation preset and never supplies those controls.

## Refresh work

While the app is in the foreground it follows one navigation view subscription for
what is on screen, as desktop does: a snapshot first, then patches. It rides the
app's one WebSocket to `/api/live` (`LiveSocket`), which also carries the change
signal and each open conversation's tail. Review is
always in that scope, for its badge, and so is the Manager list the Sidebar shows.
A detail page adds its own record (and, for Chief and orchestrators, a children
window). A new demand opens a subscription for the new scope beside the current one, as
the web does. The current one keeps the view live until the new snapshot lands,
and then it ends, so two are open only during that wait. A demand the
running subscription already carries, as for a Ticket opened from Review, waits for the
next one. Leaving a screen only narrows the next subscription. Review's skipped
entries ride the next one; its skipped order and the switch of its window to the end of
the queue open one at once. One coherent view replaces the
earlier Review, manager and ticket list reads; the phone no longer reads
`/api/review`. A launch shows the last saved view at once, if it is less than seven
days old. A pull on Review opens a fresh subscription the same way, and the
pull ends when its snapshot lands. A return from the background, a dropped connection,
a gap, a reset or an ended subscription all start a
fresh subscription, whose first frame is a fresh snapshot. A brief inactive moment, such as
Control Center or a notification pull-down, keeps the socket. The socket closes when no
stream is left to follow, as in the background. Every frame, a heartbeat too, is contact
with the server. A socket with no frame for 35 seconds is replaced; the server's heartbeat
every 15 seconds keeps a good one open. A skipped sequence number or any close except
"update needed" is a drop: every open stream ends with an error and its owner reopens it
with its own cursor and backoff, and the server replays nothing. "Update needed" sets the
same update latch as a refused request. A subscription that was current
reconnects after one second, as the web does; failures retry after 1, 2, 4 and
then 8 seconds. Short interruptions stay quiet. A sustained loss of server contact shows the native full-screen cover described in [Saved data and interrupted connections](Offline.md). Then saved work drains, as before.

Ordinary responses have one shared owner per server and exact resource key. Mounted
screens acquire handles for their documents. A payload-free change signal probes
active keys and reads changed bodies. Each body carries its own epoch and revision.
Generation checks reject late responses after a newer probe or server change.
Explicit refresh and confirmed writes reconcile affected reads immediately.
Typed decoding and response-cache reads run off the main actor. Handles reuse
accepted decoded values, and identical response bytes do not republish content.
Foreground return and reconnect reconcile active demand. Headlines and page readings
refresh at calendar boundaries without a database write. If the response arrives
after its deadline, the owner reads again at once while the screen needs it.
Repeated expired responses delay retries by 30, 60, then 120 seconds.
Change signals and reconnects respect that delay. The last release cancels the timer.
A read starts as soon as its key is demanded. Reads do not wait in a queue, so a page that opens never waits behind the
reads of a page that was left.

Headlines, holder pages and their readings use this owner. Local edits and
manual commands remain separate from accepted responses. The app session owns unfinished
holder page edits across route changes until Save or explicit discard. Unsaved
conflict drafts do not survive app termination.
Charts keep previous accepted readings, marked stale, while a newer projection loads.
The headlines list retains its shared revision. Readings also
retain shared measure and calendar dependencies, including datasets and formulas.
Ticket, Chief, Manager, settings, and deployment details use domain registrations.
Unversioned reads use their scoped navigation stamps where available. Volatile
unversioned reads retain a bounded signal fallback. Failed automatic reads back off;
explicit retry remains immediate. Artifact inventory still reads
on selection, from its saved list first; previews draw from their
[saved copy](Offline.md#artifacts) first and retain Reload. Metrics retain their foreground sampling.

Inactive resource responses have count, byte, and age bounds. The serial cache
writer coalesces bounded replacement work. Live publication does not wait for disk.
Restored responses remain stale. Cache errors do not clear durable user-work errors.
Drafts and commands stay outside this replaceable queue.

Navigation and conversation owners checkpoint admitted display at five-second
intervals during updates and on background entry. Checkpoint encoding runs off the
main actor. Restored display stays stale and never supplies
stream coverage or read credit. Conversation display retains at most 300 items
and 512 KiB of inline and expanded bodies. Visible rows keep their neighborhood.
Earlier messages keeps the top reply’s text in place even when a divider appears
above it. A trim waits until the thread rests. The phone then requests one current
page. If the two pages no longer overlap, Latest returns to the current edge.
Collapsed conversations request status without transcript content; their preview
follows those compact facts while preserving the latest unsent local message.

The view code lives in `Core/Navigation`. The wire subset is hand-written Codable,
pinned to projection 7 and wire 3, and ignores fields the server adds. Ticket,
orchestrator and Review facts are derived from view records the way desktop's
`presentation.ts` derives them, then mapped into the existing native models.
Frame application (snapshot, checkpoint, patch, reset; a gap needs a fresh
snapshot) is a pure unit that each stream applies to its own snapshot.
The server bounds a view to 256 rows and 60 per window. Mounted screens share
that budget the way the web owner shares it. Orchestrator and Chief pages acquire shared
resource handles for their pages, recaps, and detail documents. The Sidebar's
Settled card keeps its paged list read, and reads only while open; its count
comes from the view.

Opening the full conversation marks it read, as on the desktop: while it is in
front, it reads through its newest row from a current server copy, and rows that
arrive while it stays open are read too. Saved display, the dock, hidden screens
and inactive scenes earn no read credit. The read point for that conversation and
sequence moves on screen at once, and the outbox carries it to the server. Read positions never
move backwards when an older configuration arrives.
Overlapping refresh requests share a following read instead of being dropped.
The transcript projection is retained until its message, expanded body, outgoing
receipt, live text or ordering changes. An unchanged live-output reference reuses
its text; a changed byte count, version or body identity reads it again. Image
artifacts load their image once per successful document load, outside the view
body. A failed reload retains the previous document and image.

## Photo messages

The native composer prepares each photo off the main actor when it joins the draft.
Its attachment shows “Preparing photo…” and Send stays disabled until preparation finishes.
Accepted photos reuse their prepared bytes; only a combined size above 3 MiB triggers another reduction.
Restored raw drafts also prepare off the main actor before send. Newer draft edits cancel that send capture.
HEIC becomes
an oriented JPEG. Large images are recompressed or reduced to keep all image bytes
within the server's existing 3 MiB message limit. Supported photos that already fit
retain their bytes. File attachments keep their existing handling.

The same preparation applies to restored editable drafts, Review replies and explicit
retries of failed messages. It never changes a saved outgoing body.
If the server still returns HTTP 422, the phone shows a photo-specific error and keeps
the draft. An ordinary conversation restores its cleared draft only when both saved
composer versions still match the cleared versions. Newer edits stay intact. An explicit
retry gets a new message identity and clears only the exact restored draft it retries.
The server's limits and retention policy do not change.

## Appearance

Settings → Appearance offers System, Light and Dark. System follows iOS, even while the app is open.
The phone keeps this choice across launches and shares it with the share sheet.
The Lock Screen card follows iOS. The Dynamic Island keeps light text on black.

The app and share sheet use the same warm paper and ink as the web.
The sidebar scene uses the Manager’s color steps for the current appearance.
Felt 2 portraits keep their original colors and eyes in both modes.

## Typography

Shared text roles in `Core/Theme/Theme.swift` follow the mobile web's weights.
Review and Ticket titles use the approved web base of 26 points and semibold (600).
Completion text remains medium. Proposal decisions use medium, while message actions and
message prose remain regular. Notification labels and configuration headings use medium;
artifact filenames remain regular. Section headings follow their web surface:
regular for navigation and VPS, medium for configuration and Usage.

`panelsNavigationTitle` sets the weight on each native navigation item. Usage
keeps its semibold heading; other utility pages use medium. This retains native
navigation geometry and restores the destination's style on back navigation.
The Sidebar, proposals, Ticket and all Markdown use web base sizes with Dynamic Type
scaling. Other font roles remain native. Markdown text is 14 points, headings 15 points
with bold h1/h4–h6 and semibold h2/h3, and code 12.5 points.

## Proposal decisions

Review and Ticket share a read-only proposal card, with the stage on the left and
the reviewer on the right, and a docked note with Return and Approve in one
equal-width row. Proposal text fades across the scroll viewport above the note,
into the card background. The dock has a continuous opaque background. Review
artifact previews use the same fade at their dock boundary.
Review adds Skip to that row and keeps dictation; its Open ticket
sits in Review's top bar. An empty Return note focuses the field. Approval captures the displayed note
for that exact server and proposal. Notes retain the existing durable draft keys.
Approve opens a standard grouped Form sheet. Approved until lists only the stages
after the waiting one. Then reviews uses the same checkmark rows. Done is listed
when the Worker type's ceiling range includes it, as on the web. When the next
stage is Done, Approve takes one tap. The approver
in the card opens a Reviewer sheet with one tap to choose. Both sheets are shared by
Review and the Ticket page (`DecisionSheets.swift`). Both offer User and the
Ticket’s direct Manager or Chief. The card still names the current reviewer
even if that reviewer no longer qualifies. Approval shows progress during
the local save and the Outbox handles delivery. The Reviewer sheet waits for the
existing PATCH route. Both sheets show failures inline.
It never enters the Outbox and has no operation receipt. The approval limit of a
Ticket with no proposal waiting changes in its own sheet. Approve and Return retain protected operations and
saved-work recovery. Proposal text, approved steps, and Ticket titles have no phone
edit controls.

## Build and run headless

Use Xcode 16 or newer with an installed iOS 18+ simulator runtime. The committed
Xcode project builds without XcodeGen. If adding source files, install XcodeGen
(`brew install xcodegen`) and run `ios/scripts/generate-project.sh`.
Run `xcrun simctl list devices available` to find your assigned simulator's name and UDID.
Run these commands from the repository root:

```sh
PANELS_DEVICE=YOUR_SIMULATOR_UDID
PANELS_PROOF=/path/to/proof-directory
PANELS_DERIVED_DATA=$(mktemp -d "${TMPDIR%/}/PanelsDerivedData.XXXXXX")
xcrun simctl bootstatus "$PANELS_DEVICE" -b
xcodebuild -project ios/Panels.xcodeproj -scheme Panels \
  -configuration Debug -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=$PANELS_DEVICE" \
  -derivedDataPath "$PANELS_DERIVED_DATA" clean build
xcrun simctl install "$PANELS_DEVICE" "$PANELS_DERIVED_DATA/Build/Products/Debug-iphonesimulator/Panels.app"
xcrun simctl launch "$PANELS_DEVICE" com.khushaljagota.panels
xcrun simctl io "$PANELS_DEVICE" screenshot "$PANELS_PROOF/review.png"
xcrun simctl io "$PANELS_DEVICE" recordVideo "$PANELS_PROOF/walkthrough.mp4"
# Stop recordVideo with Ctrl-C, which finalizes the video.
xcrun simctl terminate "$PANELS_DEVICE" com.khushaljagota.panels
```

Do not open Simulator.app or take over the user's screen. If the assigned simulator
is shut down, run `xcrun simctl boot "$PANELS_DEVICE"` before `bootstatus`.

For a shared Mac, reuse your assigned simulator. To reset it, terminate your app.
Shut down only your assigned device, erase it with `xcrun simctl erase "$PANELS_DEVICE"`,
and boot it headless again. Use the exact UDID for every operation.

For the conversation and offline proof scripts, set the matching
`PANELS_CONVERSATION_DEVICE` or `PANELS_OFFLINE_DEVICE` to your simulator's UDID.
Set `PANELS_CONVERSATION_LANE` or `PANELS_OFFLINE_LANE` to its assigned lane name.
The notification proof uses `PANELS_PUSH_LANE` to select an already booted simulator by name.
Use the same lane name across scripts so they share its lock.

## Official TestFlight signing

The release publisher uses Blue Door Labs team `FB99BBDJBA` and bundle ID
`com.khushaljagota.panels`. Version 0.1 started at build 1. Release builds for
physical iOS use automatic signing and the Push Notifications capability, with
`aps-environment=production`. Push registration remains disabled. The app declares all four interface
orientations for its existing iPhone and iPad device families.

The share extension needs its own App ID, `com.khushaljagota.panels.Share`, in the same
team. Its keychain sharing uses the team prefix that every profile already allows.

Debug and simulator builds remain unsigned. Generic iOS compile checks can
continue to pass `CODE_SIGNING_ALLOWED=NO` explicitly. Generate the project after
changing signing settings in `project.yml`, using
`ios/scripts/generate-project.sh`. The wrapper corrects XcodeGen 2.46’s nested
capability serialization bug so the committed Push capability remains a dictionary.

Archive with the authorized App Store Connect API key and
`-allowProvisioningUpdates`; pass `-authenticationKeyPath`,
`-authenticationKeyID` and `-authenticationKeyIssuerID` from private inputs.
Export with automatic signing and `method=app-store-connect`. Before upload,
inspect both the archive and exported IPA with `codesign -d --entitlements :-`:
the distribution app and embedded profile must contain production APNs and the
expected application/team identifiers. Verify the exported signature and version
and build number, then upload. Check App Store Connect processing and internal
tester access separately.

Once external TestFlight is open, add every uploaded build to the external
group after Apple processes it. Enter the build's **What to Test** notes.
If App Store Connect asks for review, submit the build and wait for approval.
Confirm that the external group lists the build as available for testing.
Follow the [iOS compatibility review](../ops/ios/compatibility.md) for the
server's iPhone version floor and the required TestFlight evidence. See
[Apple's external testing instructions](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/).

## Small verification target

```sh
xcodebuild -project ios/Panels.xcodeproj -scheme Panels \
  -destination "platform=iOS Simulator,id=$PANELS_DEVICE" \
  -derivedDataPath "$PANELS_PROOF/DerivedData" \
  -parallel-testing-enabled NO test
```

## Permanent screen tests and one-off reviews

A permanent screen test runs on every release. Admit it only for a core journey
that a real screen must prove. Keep one or two tests per journey. Merge overlapping
walks into one walk. Use host or model tests for logic, state, wording, and layout.
Use one-off Simulator reviews for appearance and visual polish.

`PanelsNotifications` runs `PanelsTests` and the five permanent methods in
`PanelsNotificationUITests`. `Panels` runs the unit target. The permanent list is:

| Method | Core journey |
| --- | --- |
| `ConversationOperationTests/testOperationsAgainstLocalStub` | Open a conversation, read, reply, and paste and send one image. |
| `ReviewMessagesTests/testUnreadReplyRefusalQueueAndHistoricalNavigation` | Reach Chief and Review through the Sidebar, reply, and follow the conversation route. |
| `ReviewMessagesTests/testSplitCardsSkipAndReturn` | Act on a Review item and return to skipped work. |
| `OfflineOperationTests/testEveryActionLandsOnceAcrossDroppedConnectionsAndLostResponses` | Send, approve, send back and mark read through dropped connections and lost replies; each lands once while transient failures stay quiet. Try again resends a refused message once. |
| `ServerReachabilityTests/testUnreachableServerShowsCoverAndRecovers` | A short loss stays quiet; sustained loss covers an open sheet. Continue offline retains saved work, and recovery clears the cover and sends queued work once. |

Discover the native tests before a release run. Discovery must find all five
methods. A selection that executes zero tests fails, even if Xcode returns success.

`PanelsReviewUITests` and the separate `PanelsReview` scheme contain opt-in native
regression checks. Use the existing fixture harnesses with `--review` and an
explicit method. Each method names its fixture boundary. The release scheme
keeps the five permanent methods above.

Every screen method needs a native reason in [the test inventory](../scripts/test-inventory.json).
This applies to opt-in methods and any standalone screen harness as well.
The required pull request check verifies the inventory and the iPhone ceiling.
Raising the ceiling requires separate Chief approval. Use the shared fixtures
for design reviews, keep the screenshots and recordings, and retire capture-only
methods when the review ends.

A route without a screen test still needs a one-off check when a change touches it.
Keep physical-device gaps on the phone checklist, including server entry and Save,
airplane-mode delivery, page edit and Save, and notification taps.

A flaky test is a defect in the test or the product. Find and fix its cause.
Do not use retries, longer timeouts, or load allowances to obtain a pass.
After a tap, wait for its result with `waitForExistence` or
`waitForNonExistence`. Share the transition deadline across related assertions.
Bind each row by its own stable identifier. Do not bind a changing list through
`firstMatch` or a row position.

`PanelsTests/Fixtures` contains response samples from read-only GETs on
2026-10-22. Host tests cover wire contracts and model behavior without a browser
or backend host. Simulator results do not prove physical-device haptics, frame
rate, delivery through APNs, or every navigation route.

## Services and ownership

| Folder | Owner / integration surface |
| --- | --- |
| `Panels/App` | Shared shell and `AppRoute`; coordinate additions with integration owner |
| `Panels/Core/Networking` | Shared `APIClient`, GET endpoints, `LiveSocket` (the one live WebSocket) |
| `Panels/Core/State` | Shared observable `AppStore` and foreground refresh lifecycle |
| `Panels/Core/Theme` | Shared web-derived tokens, Dynamic Type, `Haptics` |
| `Panels/Core/Components` | Shared deployment strip, retry state, `ConversationPlaceholder` slot |
| `Panels/Models` | Server DTOs split by domain; extend the relevant domain file |
| `Panels/Features/Review` | Review worker |
| `Panels/Features/Sidebar` | Sidebar |
| `Panels/Features/Ticket` | Ticket worker |
| `Panels/Features/Orchestrator` | Orchestrator worker (server calls it manager) |
| `Panels/Features/Chief` | Chief of Staff worker |
| `Panels/Features/Artifacts` | Artifact list and viewer worker |
| `Panels/Features/More` | Settings, Usage, VPS and the Settings places section |
| `PanelsTests` | Focused contract verification; coordinate shared fixture changes |
| `project.yml`, `Panels.xcodeproj` | Integration owner; regenerate once after combining added files |

Inject `AppStore` through SwiftUI's environment. Use `store.client` for detail
reads. The shell owns `store.run()`, keyed on `AppStore.follows(scenePhase)`. It follows the view subscription and the change
signal over the one socket, closes it in background and reconnects after disconnect. Pull to refresh on
view-backed screens calls `store.pull()`; refreshes after confirmed writes call `store.refresh()`. Screens state
their windows with `store.setNavigationDemand`; detail pages use `.navigationDemand`
and key reloads with `.reload(onChangeOf:)` on `store.ticketStamp`,
`managerStamp` or `chiefStamp`. Overview reads run
concurrently and retain previous data with an explicit error on failure. The Sidebar
lists the active Managers from one window. A manager's detail
supplies its complete grouped tickets. Tickets whose parent is settled stay inside
Settled, so a settled parent never gets a second active card.
Artifact directories refresh on selection and pull-to-refresh because filesystem
writes need not emit a database change.

`ConversationNavigation` supplies the shared composer and conversation page on Chief,
Orchestrator and Ticket, described below. Artifact viewing uses native file screens. Usage, VPS and Settings have native read-only
screens.

Orchestrator and Chief pages show expandable recaps and grouped workers, with
one Ticket mark per row. An unread message takes priority over your approval,
your answer, Paired, and Errored, in that order. The gray agent approval icon
yields to active work. Working and Setting up share a synchronized spinner.
VoiceOver reads the visible mark by its web name. Active groups start open; Backlogged
and Done start folded. Chief loads its own paginated workers and retains loaded
pages after live updates. The native bar carries no title.

The actions button in the bar opens a grouped Form sheet with Ask for a recap and
Copy link. Orchestrators also offer Settle or Reopen. Recaps show up to eight lines.
Folded groups show their loaded unread count. Group folds are silent; confirmed writes give success haptics.

Ask for a recap uses the existing recap-request endpoint through the API adapter.
It sends only after an explicit tap and waits inside the sheet, as the Ticket
actions do. A refused delivery shows inline in the sheet. An uncertain delivery shows
no connection note. Simulator verification
uses read-only navigation; recap requests are verified with an in-process mocked
URL session and never sent to the live server during tests. Settling also has
mocked request-contract coverage.

The ticket page adds API actions for recap requests, backlog/resume, approval
limits, proposal acceptance/return and pristine worker setup. Live simulator
verification is read-only; ticket writes are exercised only with an injected stub or
URLProtocol interception.

Review supports approval and send-back through its API adapter; see
`Review.md` for its behavior and focused verification. Live-server simulator
verification remains read-only; mutation verification uses a mocked transport.

Haptics follow one scale, defined in `Core/Theme/Haptics.swift` and played only
through `Haptics.play`. Each name is a moment: `selection` (a value changes in a set),
`tap` (light: push and back by the owner's 2026-10-22 rule, Skip, cancel), `press`
(medium: a commit that waits, a recording, a long-press menu), `snap` (rigid: a swipe
or drag crosses its threshold), and `success`, `warning` and `error` for the outcome of
something the owner started. One moment plays one haptic. An error plays only beside its
reason, and background updates, reads and read retries never buzz. Disclosures, menus and
sheet dismissals are silent. Pull refresh, switches and alerts keep the system's own
feedback. The generators are prepared ahead of drags and writes, follow the system
haptics setting, and recording sessions allow haptics so that record start and stop play.
Native pushes retain system motion; shared disclosures use the same bounce-free
spring, with instant changes under Reduce Motion.

## Usage, VPS and Settings

Usage reads every machine's saved allowances, one section per backend and machine
("Codex on Mac 1"), plus recorded local CLI token and
cost totals for today, 7, 30 or 90 days. Provider filters apply to the totals and
chart. Missing values stay unavailable and partial source reads show their issues.
Each allowance section shows its card line as the web words it: the account and
when the machine last answered, a sentence when the last card read failed, and one
when the figures belong to the previous account.
Pull-to-refresh and the toolbar refresh button ask every available machine at once
for fresh allowances and reread local CLI records, just like Usage on the web. An
unavailable machine is named and keeps its last figures. Existing readings stay
visible during refresh; a failed read keeps the previous allowance and says so.
The toolbar refresh plays its outcome as a haptic. Pull to refresh keeps the system feedback.
Opening the screen only reads stored values. Cost estimates are not bills.
The Panels server row at the top of Settings displays deployment status without
opening a page. The Updates row opens the software update page. Its detail names
an offer or a failure. An update starts after the native confirmation alert.
A full-screen view follows the restart and shows a late or failed update if needed.
Machine failures have one retry action that uses each machine’s own target.
Update actions run once and never enter the message outbox.
VPS has its own navigation row.

VPS reads machine measurements, CPU history, services and paged processes. Its
15-second foreground poll preserves the loaded process window. CPU history offers
5 minutes, 24 hours and 30 days; points do not connect across missing samples.
The app never renews the server's activity lease. Stale readings keep their sample
time and show “No feed”. Pull-to-refresh also reloads history.

Settings reads agent launch defaults, role skills, schedules and notification
preferences. Notification switches change the same server preferences as the web.
A failed save retains the confirmed value and offers Retry. Other configuration
remains read-only; management stays on the web.
The Server sheet changes only this app's stored HTTPS address. Its save closure
can be replaced by a stub. Native notification permission, APNs token handling and tap routing are implemented.
Server delivery remains disabled until the APNs endpoint and Apple signing are
configured; see [the notification handoff](NOTIFICATIONS.md).

The four system-screen tests cover gaps not covered by the foundation fixtures:
nullable recorded cost versus a real zero; per-core CPU conversion and missing
memory; fractional allowance timestamps and an absent feed; and unsafe server
addresses. They reuse the API decoder and have no connected test host. Run them
on macOS without a simulator:

```sh
ios/scripts/test-system-models.sh
```

For this delivery, all simulator testing and Gemini motion review were deferred. Verification is a generic iOS Simulator SDK compile, these host
unit tests, and decoding eight read-only endpoint snapshots. No iOS interaction,
motion, or physical haptic behavior is claimed as verified.

## Motion

The iPhone app, Share extension and Live Activity share the four springs in
[PanelsSpring.swift](Panels/Core/Theme/PanelsSpring.swift). SwiftUI takes the duration
and bounce from [the web definitions](../web/src/lib/motion/springs.ts).
The [motion test](../web/tests/motion.test.ts) checks both copies of each pair.
UIKit takes its physical parameters from the same SwiftUI springs.

Small changes use state. Content, charts, the composer and Review cards use move.
The sidebar and its cards use frame. Only frame bounces. Broad fades use colour.
Native navigation keeps its system transitions. Spinners keep their own rhythm.

## Sidebar

The Sidebar slides over the current page. It opens from the Sidebar button at the
leading edge of a root page's bar, or a drag from the leading screen edge of a root
page. That drag is the system screen-edge pan, so taps and page drags are untouched;
on a pushed page the same edge is the system Back swipe. It closes on a tap on the
scrim, a choice, or a drag back that starts anywhere on the panel or the scrim.

One offset places the panel, the scrim and the shadow (`SidebarPresentation`). A
finger moves the panel 1:1, and past fully open it stretches with resistance. A
mostly vertical drag stays with the card lists, and a card under a sideways drag
does not open. On release, a flick faster than 300 points per second goes its
way, and a slower release goes to the nearer side (`SidebarMotion`). The panel then
continues at the finger's speed on the frame spring. The button, a tap and a
choice use the same spring. Each motion starts its clock on
its first drawn frame, so a late frame plays the whole motion and does not skip to its
end. The panel stays on screen until it has slid away, and a finger can catch it on the
way. With Reduce Motion, drags still follow the finger; other sidebar moves use a short fade.

A choice that opens another page closes in a different way (`SidebarCardClose`). The
offset engine draws on the main thread, and a new page holds the main thread while it
builds. So the choice takes a picture of the panel, commits its slide to Core Animation
at once, and removes the live Sidebar. A plain shade takes over from the scrim in the same
turn and fades with the slide. Core Animation keeps both moving while the page builds. The
page switch runs on the first frame after that turn is committed on which the chosen page's
reads are on their way, at most six frames later. While the picture slides,
the shade takes touches, so a quick second tap does not reach the page underneath. The
shade fades its colour, not its alpha, because a view takes touches by its final values.
Under the closing panel the new page builds only its frame: bar and title. The choice
itself starts the reads that a Manager or Chief page waits for (`ResourceHandle.open()`)
and holds them until the close ends. Building the page holds the main thread, so the switch
waits for those reads to start. The page then takes those
reads instead of a second one. Its Tickets, sections, artifacts row and chat dock mount
when the close ends (`AfterSidebarClose`) with their data or saved copy. A choice of the page already on
screen, and every choice with Reduce Motion, closes with the offset engine.

The Chief comes first, then active Managers in their saved order. Each card shows
the holder’s Felt 2 portrait and full name. The portrait character selects the same scene as on desktop.
Each theme keeps the rich palette through a press or selection.
The app bundles the scene generator and grain tile from `web/src/lib/storybook`.
`SidebarScene` runs the generator off the main thread and caches the print by character, size, appearance and title bounds. At large text sizes the name
can move below the portrait. A fixed column on the right holds the unread dot
or, if there is no unread message, the activity ring. Tickets stay on the
Chief and Manager pages and in Review.

The bottom matches the desktop's. There is no line: the list fades into the bottom row while
more of it is below. The row has two cards. The Review card reads "341 to review", or "All
clear", with its icon. At large text sizes the words drop and the count and icon stay. The
other card holds Settled, Usage and Settings as icons with 44 pt targets. Settled and Usage each
open one card above the row, as the desktop does: a full-width box grows upward to the card's
height on the frame spring, the card rises with it from behind the row, and the list above gives it
room. Nothing fades or grows sideways. When rows arrive late or one card replaces another, the
box moves to the new height in the same motion. Only one is open at a time, the same icon closes
it, and it closes with the Sidebar. A tall card stops at about half the Sidebar and scrolls.
Settled lists the settled Managers, each with its 32 pt avatar; each row has Reopen, which uses the existing Manager
endpoint, and stays visible because a phone has no hover. Usage shows what the desktop's card
shows, laid out the same way: each account's mark, provider and email, a refresh failure on its
own line, then one line for each limit, with its name, a bar of what is left and the time until
it resets. A model's limits sit under the model's heading. It has one refresh and is read only
while the card is open. The Usage page under Settings keeps its fuller ledger. The Usage icon
draws the desktop's thin bars, which no system symbol has. Settings opens the Settings page
itself, as the Review card opens Review, and is marked while Settings is on screen.

The Manager list is always in the navigation view scope through a permanent demand,
so opening the Sidebar does not change the stream. Opening the Settled card adds its window
while it is open. The whole card opens the holder's page.
A card or a Settled row shows its pressed look while the finger is down, as a normal
button does. A long press on it opens Copy for its title and does not open the page.

A Ticket link, from a notification, from `/#/review?ticket=…` or from
Review's Open ticket, opens on top of Review, and Back returns to Review. A Chief or
Manager link opens that destination at its root. `/#/review` opens Review at its root.

## Artifact integration

Ticket and Orchestrator pages expand their artifact catalog beneath the Artifacts
row. `ArtifactsRow(owner:count:)` supplies the shared 50pt entry row and count;
it is absent at zero. Chief has no artifact catalog. Folders expand in place too.
`AppRoute.artifact(owner:path:title:dock:)` opens a specific managed file. Catalog links
retain their actual file owner, including links to files on another ticket.

The inline list reads on expansion and when the owner's file count changes, with paging and a search
field for larger catalogs. HTML runs from its Panels URL in a persistent WKWebView with relative file assets and ordinary page navigation. HTML previews offer Phone width and Fit
desktop. Fit desktop scales a 1024-point canvas into the available width; pinch
zoom lets the reader inspect a fixed-width design without changing its styles. Folder sections show five files before
expanding, with image thumbnails.
The HTML viewer is a small browser. Its Back steps back through the page's own history
and closes the viewer only on the first page. A swipe from the leading edge does the same.
The ••• menu holds Forward, Refresh, Open in Safari, Copy link and Share, and the title
names the page on screen. Refresh reloads the artifact that was opened, not a page it
moved to. Pages on the Panels server, images included, load in the viewer, and so does a
new window. Outside web pages open in Safari. Email, phone and app links open directly.
A Markdown link to a Ticket, Manager or the Chief opens that screen on top of the
artifact; a link to Review opens Review.
Markdown uses the shared renderer below, and images support pinch, pan and double-tap zoom.
PDF uses continuous PDFKit scrolling, supported media uses AVKit, and other
supported files use Quick Look. Text wraps and previews at most 256 KB.
Sharing sends the downloaded file through the system share sheet. Temporary files
are removed when their preview and share sheet release them. Files too large for the Markdown or original sandboxed HTML preview remain available to Quick Look or sharing. Copy link
copies the web preview address. Artifact pushes and zooms are silent; Copy link
uses success feedback and reload errors use error feedback. The shared shell
retains ownership of global navigation feedback and deployment chrome. The route's
`ArtifactDock` says what sits below the file, chosen by where it was opened, and
further artifact links keep it. A Ticket, Orchestrator or conversation page docks
the same native conversation as that page, image previews included: the viewer
resolves the current conversation ID from the owner and uses the owner send door. A
full conversation page keeps the model it opened with, so its draft, tail and read
point stay one when an artifact docks a composer for the same owner. A Review card docks its own controls on the card's decision, so the
note or reply is the card's draft: the proposal's note, voice, attachments, Skip,
Return and Approve with its sheet, or the message's `Reply…`, Skip and Mark read, with
any refusal. Only the top viewer docks them. Acting there, or the card leaving the
screen, closes every stacked viewer back to Review, and the queue moves on as if the
card had acted. Catalog files keep the catalog's conversation owner while managed
links retain their actual file owner. Listing, opening, reloading and sharing
artifacts do not write to the server; sending a message requires an explicit tap.

Artifact links in proposals, messages, Ticket fields and page prose stay inline
with their authored labels. Only linked photos and videos also display inline.
The shared media selector excludes code, external links and every other file kind,
so Review never reads or expands a text file before a tap. Audio stays a link.
A tap opens the existing native viewer. Conversation text resolves relative links
against the configured server and uses the same managed-file route. Artifact
catalogs and viewers keep their existing presentation.

One renderer, `PanelsMarkdown`, shows Markdown on the artifact page, in proposals,
messages, Ticket fields, page prose and conversation rows. The caller picks the text
size: the artifact page reads at the system body size. Manager and Chief page prose reads
at 15 points in the recap's tone, with its headings one point larger, so it sits under
the page's head as it does on the web. Review cards, Ticket fields and conversation rows
keep the compact size. Code and tables scroll
sideways inside the page, and text hugs its width, so a short own message keeps a short
bubble. Each view parses its source once. Only the artifact page lays blocks out lazily,
so conversation rows keep stable heights. A closed `panels-chart` fence that passes the
web's checks draws a Swift Charts bar or line chart with the page chart number formats. Any
other fence stays code. A fence inside a quote is not read, so a quoted chart, which the
web draws, shows as quote text.

Artifact logic tests cover cross-owner URLs and encoding, unsafe file paths,
Markdown code blocks, chart fences and specs, and the photo/video-only rule. The media cases cover a gap
in the earlier URL tests: file links must not enter the automatic media loader,
and literal code must not load photos. They reuse the existing XCTest target and
require no server. Simulator captures are a separate read-only smoke
pass, and do not establish physical-device haptics or frame-rate performance.

## Native conversation

Chief, Orchestrator and Ticket share a docked status line and a composer. The line
shows the spinner while the agent works, the status words, and "New ›" while a message
waits, or only a chevron. It shows no message preview. The docked composer and the full
conversation's composer both sit 16 pt above the bottom of the screen and 8 pt above the
keyboard, so the composer does not step when the conversation opens or closes. While
either composer holds the keyboard, opening the full conversation, Back and the edge swipe
pass the keyboard to the composer that arrives, so the keyboard stays still. Tapping
the line pushes the full conversation onto the current destination's page path
(`AppRoute.conversation`), with the native back button and a ⋯ menu in the bar; Focus,
Team and Full are in ⋯, and Team shows only when the home serves it. The bar draws no background,
line or edge effect there. Messages scroll under it and fade into the page color, as in iMessage.
On a Ticket that runs on another machine, they fade under its machine label. The docked composer exists only while its page is the top page, so
an open conversation never has a second composer under it. Back or an edge swipe
returns to the same page and scroll position; completed
navigation gives light haptic feedback. Both composers share the same draft and
conversation model. The chat uses the page surface with raised outgoing-message
bubbles, the thread and input; it does not repeat the latest-message line. The page's bottom bar remains
available for sending without opening the chat. At rest the line remains visible
while typing and recording,
with the server's activity for the conversation: Working for an elapsed time, Waiting for you
while a running turn asks you something, Starting, or Idle, followed by the latest message
when one exists. “You:” identifies outgoing previews. Continuing background work keeps the
working state. The phone keeps no rule of its own for this; against an older server that
sends no activity, the status decoder reads it from the turn, its asks and background tasks.
Unknown connection or machine activity replaces that claim with an explicit unknown state.

The empty composer is at least 48 points tall with a plus and microphone. Text
opens a card with the input above the controls. At accessibility text sizes the
model choice stacks above the action row, and icon sizes stay within
their tap targets. Labels can grow with the text size. The bottom uses the
system safe area plus one point, matching the 35-point reference on the target
phone. Backend names and marks come from the server's driver list. The three built-in
backends keep their bundled marks; another backend shows its PNG icon, or its initials.
The model sheet reads the backend catalog and applies the selected model
and reasoning to the next message. A message names a model or reasoning only when
the pick differs from what the conversation runs on. The server holds a message
that names a model until a new turn, so an unchanged pick would turn every steer
into a wait. The selection follows the conversation until the owner picks another
value. An existing conversation keeps its backend.
The plus menu accepts files, library pictures, camera photos and a slash command. A message
uses the default delivery mode: steer, or queue when the conversation's backend cannot join
a running turn. Stop interrupts the running turn. The separate
microphone remains available while working or editing a draft.

A message appears at once with no delivery label, and the outbox sends it again
with the same ID until the server answers. The local message and its server row
share one visual identity and position. Only a refusal shows: a "Not delivered"
line with its reason under the message, Try again, and a "…" menu with Edit, Choose
another model when the model was the reason, Copy error and Dismiss. Suppressed
delivery says why the message was not delivered. A message the server holds, such as attachments or a model change
waiting for the turn to end, appears above the composer with the server's reason,
Steer in and removal, including after relaunch. Receipts settle delivery even when
the corresponding row falls outside the loaded window.
System and other-agent prompts retain their sender labels in the thread and latest
line; only owner prompts are attributed to You. Conversation pages share one refresh
error inside the composer; a read that cannot reach the server shows none. Speech errors, attachments and retry controls also stay
inside its border. Parent refresh failures never add a footer between the
input and keyboard.

A new reply follows the bottom only while the reader is already there; scrolling
up keeps the reader's position. Latest appears once the reader is more than 120
points from the bottom, and fades away within 32 points. Touching the thread or
making a small scroll does not make it flash. The 44-point button sits at the
lower right, 16 points above the conversation area boundary, clear of the line
and composer. A small dot means output arrived while the reader was away; it is
not an unread-message count. Tapping returns to the scroll view's bottom edge,
keeps the keyboard and draft, and resumes following through streamed completion.
The return uses the shared entrance motion; Reduce Motion makes it immediate.
A row that opens, such as a step, a run or a failed turn, always opens below and
keeps its place, also at the bottom. A tap on a row stops following. Output follows
again once the newest line is back at the bottom, for example after the row
closes. Until then, output gives Latest its dot.
See [the Latest review](ConversationLatest.md) for the diagnosis and focused proof.

The foreground surface subscribes to the existing Focus/Full tail and applies its
snapshot and change frames directly, without re-reading the transcript. A frame
reads only changed live text and receipts for unsent messages; the configuration
is read once per connection and again when the owner's latest message or the
turn's running state changes. A gap or reset reopens the tail for a fresh
snapshot. Full subscribes
to live output and reads its versioned text body. Streaming and recorded replies
share a visual identity. The server selects the same Focus rows for iPhone and web.
Focus includes messages between agents in both directions, blocked safety checks,
background tasks and subagents. Each task keeps one row through completion.
Earlier pages and deferred bodies load on demand. Turn heads preserve elapsed and
settled work. Earlier messages in Focus exclude steps and work notes.
Full reads the turn and tool-run scopes and preserves narration and system history.
Every item that is not a message is one 32-point row, drawn as the web draws it: a
16-point mark, a label and a quiet preview. A ring turns while the item runs, a finished
item is quiet, and a failure says so in red. An item with more to show opens in place onto
a card, with a copy button. A run of tool calls says what it did in one sentence, such as
"Ran 2 commands, read 1 file", and opens onto its steps. Subagents, background tasks,
asks, safety checks, commands, model changes and messages between agents are their own
items. A request that still waits for the owner shows its answer card in place of its
item. The words and icons are ported from the web's code, so both apps say the same thing.
Spacing follows the web: 32 points between turns, 16 between blocks, none between work
items. Short 28-point separators are two points thick between adjacent agent messages. Conversation prose, code,
composer text and dock text use 15-point text with Dynamic Type. Markdown headings
use 20 points, status uses 15 points, and attribution stays compact at 13 points. Review card styles are unchanged.

Message pieces remain typed and ordered. Owner attachments precede their text;
agent pieces keep their original order. Stored images use inline thumbnails and
open the native full-screen pinch-to-zoom viewer. Video files show a poster and
open native playback. Both use validated conversation-scoped downloads through
the native request factory. Thumbnails decode off the main actor, and an outgoing
local thumbnail remains until its stored replacement loads. Other files retain
their filename and system preview. Video intake belongs to the composer upload flow.

Chat and Review share the same answer cards. The conversation dock opens the current
request in the thread. A permission card shows the requested access and the agent’s
choices. Each question that allows a written answer has its own composer for text
and files. [Review](Review.md) describes how the phone saves and sends answers.

A credential request uses the same form in the thread and in Review. A pending card asks for the key name and the
key in secure text entry, or one entry per named field, and a file field takes a file from
Files and keeps only its text. Under each typed key it shows the length that the server's
save rule keeps. Save and Decline call the owner's credential request path directly, never
the outbox. A replacement whose key changed offers Review before a new save. A settled card
is one item, such as "API key saved", with the result's delivery. If the agent refused
delivery, Retry delivery sends the outcome again without the key. An uncertain result asks
the owner to check the conversation. In the thread, a pending request is a "Needs a key"
item that opens onto the form.
Typed values live only in the memory of the open conversation or Review card. They clear
on save, on decline, when the request settles elsewhere, and when the owner leaves it. They survive
a visit to another app, so a key can be copied from Safari. `--review` with
`PANELS_CONVERSATION_TEST=ConversationOperationTests/testCredentialRequestCardsSaveAndDecline`
saves a pasted key, saves named fields with a key file, and declines a third request
against the stub. Place a fake `AuthKey_TEST.p8` in the Simulator's On My iPhone folder first.

Opening shows the latest line. While the owner reads, the thread holds the row at
the top of the screen when rows above it change height. Picture and video boxes
take their final size before the picture loads, from the size the sender gave.
Speech starts on an explicit tap after permission. Words are held until recording
ends, then appear as an editable draft. A page and its own full conversation share one
recorder, so a recording keeps going when you open that conversation or go Back.
Leaving every composer that shows the recorder, or the app leaving the screen, ends
the recording and keeps the words heard so far in the draft. Only Cancel discards
them. Nothing sends automatically. Reduce Motion removes the composer shape animation. Navigation transitions follow
the system accessibility setting.

`ios/scripts/test-conversation.sh` runs the Foundation host checks.
`ios/scripts/test-conversation-simulator.py` provides an opt-in loopback stub and
UI scenarios in the same host for the keyboard, scroll position, delivery transitions, model
sheet, voice-draft flow, page opening/closing, queue controls after relaunch,
offline status geometry, largest-text controls and system sender attribution. The layout/attribution case can run independently of delivery waits.
It serves no driver list, so the app shows its fallback names and marks. With `--review`,
`--driver-review` adds `GET /api/drivers`, its icon route and two more backends: one with a
PNG icon and one with only an SVG icon, which shows initials. Hermes stays a backend the list
does not name, and its card lists no efforts, as on a real server. The same flag serves the
Ticket's backends by POST, makes the Ticket's worker setup editable, and serves Settings
Workers and the Chief's settings. Codex's
model resolves to a dated model the server names "Sol (November)".
`--hermes-conversation`, with `--driver-review`, runs the conversation on hermes with a stored
effort the card does not offer. `--no-steer` makes the conversation say its backend cannot
join a running turn, so a message queues.
The detail-page scenario reuses that host and the existing Ticket/Orchestrator
fixtures to check native push, edge swipe and Back, retained drafts and restored
page scroll positions. It also checks that the back button and ⋯ menu are in the
bar, no title shows, and the lens changes through ⋯. Ticket and Orchestrator run with both light and dark system appearances. The runner restores the previous system
appearance. It records screenshots of the pushed page, cancelled swipe and
restored parent. This native navigation boundary is absent from host model tests. It uses no additional server
or browser host.

It locks PanelsLaneA, uses the
separate task bundle, and does not boot, shut down or erase a simulator. Set
`PANELS_CONVERSATION_OUTPUT` to an external evidence directory. The optional
`PANELS_CONVERSATION_LANE`, `PANELS_CONVERSATION_DEVICE`, and
`PANELS_CONVERSATION_BUNDLE` select another assigned, already-booted lane, or a
task's own booted simulator named as the lane, and a separate task bundle. `PANELS_CONVERSATION_TEST=ConversationLatestTests` selects
the focused Latest scenario in the same host. Debug smoke mode
is restricted to loopback; without a valid stub URL it uses a closed loopback port.
The voice scenario injects recognition output: it does not prove microphone capture
or speech recognition. Physical-device haptics, VoiceOver, audio transcription,
camera capture and server read-marker writes remain outside this proof.

## App-wide feel pass

Chief and Orchestrator headers use the already loaded identity during
the initial detail read. Ticket navigation uses its cached title. Activity marks
reserve their width so arriving unread/working indicators do not rewrap titles.
Expanded recaps stay expanded during refresh. System list headers
preserve mixed case; static group labels use title case.

The polish revision was compiled with the generic iOS Simulator SDK and four
build jobs, and the four existing host system-model tests passed. Lane B was shut
down and this task forbids booting it, so there was no simulator capture or runtime
navigation pass. The Ticket and Review redesigns are integrated and preserved.
Combined interaction review remains outstanding. Physical haptics, motion
and live regrouping still need runtime verification.
No live write was sent. No tests were added for these presentation changes.

## Accessibility polish

The Sidebar keeps its default font sizes but scales them with Dynamic Type. Worker,
settled and artifact rows wrap titles at accessibility sizes; worker group counts
stack below their labels. Artifact file types move below the name. Deployment
status can wrap, and Ticket has a full title in the scrollable content. Recaps
show their full text at accessibility sizes or with VoiceOver enabled, without
the measured clipping used by the compact preview. Settings, Usage and
VPS use menu pickers at accessibility sizes so segment titles do not truncate.

Conversation rows expose their title with unread and working state as one
VoiceOver stop. Worker groups announce count, unread count and expansion state.
Artifact Share/Copy link have named accessibility actions;
file and folder rows announce their type or item count. Main loading states name
what they are loading.

This pass was checked with a generic iOS Simulator SDK build and the four macOS
host model tests, without booting a simulator or contacting the live server.
Those checks do not verify rendered wrapping, VoiceOver focus/action behavior,
or physical haptics. A device accessibility pass remains necessary. After integrating the Review screen, approval stages expose their selected state,
approval and Send back retain labels while busy, and the revision field names its
purpose. Review actions stack at accessibility sizes and proposal/recap controls
expose their text to VoiceOver. No new tests were added for these
view-only edits: the existing host tests cover model contracts, while actual text
layout and assistive interaction require the deferred runtime check.

## Saved work and offline recovery

[Saved data and interrupted connections](Offline.md) describes the on-phone cache,
saved drafts, and the outbox that saves every message, decision, mark read and Review
recording, shows it as done at once and sends it while the app is in the foreground.

## Loading and retry states

A page opens with what the phone already knows, at full size: the title from the row
that opened it, and any saved copy. The rest of the page stays hidden until each of its
reads has answered, then shows in one frame. Chief and Manager pages start the reads of
their Tickets lists and authored page when the page is chosen, and show the recap,
Tickets and sections together. Charts fill their own frames when their readings arrive.
Chief and Manager pages show nothing in place of an empty active Tickets list.

Review, Chief, Orchestrator and Ticket share one loading state. A read that answers
within a second shows nothing while it loads; a slower one shows the loading ring. No
placeholder stands in for content. The retry screen appears only when nothing
has loaded and the server refused the read; a read that cannot reach the server
keeps the ring until sustained loss requires the shared connection cover.
Failed refreshes keep the last content visible, including an empty result, with no local note. Retry buttons remain disabled until their request
finishes. Artifact previews also retain their downloaded document after a failed reload.

The conversation dock takes a Ticket's machine from the page's Ticket or the row that
opened it. Until it has read the status and the machine, its status line is blank at
its full height. It says "Current activity is unknown" only after a failed read,
while the server is unreachable, for a machine out of contact, or when no status has
arrived after two seconds. The conversation shows "Loading messages" only after a
second; a failed read says so at once.

Ticket supports pull-to-refresh. Chief and Orchestrator use the system pull
feedback without an extra haptic. Review's summary keeps its running-agent line and its return button.
Artifact image, PDF, media and Quick Look viewers keep Refresh in the ••• menu; text, markdown and HTML retain their existing refresh gestures.

A one-off Simulator review recorded these openings frame by frame against the offline
fixture, with each read delayed 150 ms. `SystemScreenTests` checks when the dock says
"unknown" and when it waits.

## Scoped iOS fixes (pios-fix2)

Rows share one activity mark: an unread dot takes precedence over
the fixed-size working spinner, matching the web. They never appear together. Reduce Motion substitutes a static
working mark. Page titles carry no activity mark, as on the web. The conversation dock shows
working with its spinner and unread with "New ›", together while the agent works.
The Chief has no eyebrow or reserved eyebrow height; its header uses its natural
content height, as do orchestrator headers.

## Main release synchronization (2026-10-23)

The app includes main release `7379896f`, merged from the iOS branch's common
ancestor `ff1a4e5b`. Review and ticket approval keep their existing request shapes;
reviewer choices follow the server's authority checks. Send-back, artifacts, native push
registration and the payload-free change stream retain their existing contracts.
The server now derives notification attention from current external requests and
suppresses obsolete internal review notices; iOS continues to read those facts.

Deployed appears only while both `valid_until` and `success_display_until` are
usable and in the future, with a connected stream.

Dependency-blocked workers take precedence over Agent and Errored on complete
worker pages. Loaded settled rows
sort by newest update, with identifier ties. Unread remains
a row mark, without a Messages group. Desktop rail geometry and browser bundle
reload prompts have no native counterpart. The shared conversation still uses
native scrolling; Latest returns to the newest loaded message, and opening
the page does not permanently enlarge the underlying page's reserved bottom space.

`SyncMainTests` contains two host checks: independent success deadlines (old coverage
had one deadline), and a blocked Ticket shown in the Blocked group that the server sent. They reuse the existing host package and decoder, with no connected host.

The iOS app no longer displays interruption accounts or manual worker restart in
Settings. The conversation Stop control only interrupts the current turn; it does
not expose interruption accounts or restart workers. The
remaining deployment status decoding does not require interruption fields.

## Ticket disclosure and conversation input spacing

Ticket Steps starts collapsed, with the total count visible in the same 50-point
row as Artifacts. The list opens inline; individual step links keep their reading
pages. Both disclosures use the existing plain toggle without an extra animation.

Speech updates trim leading and trailing whitespace from the recognized text and
the existing draft before joining them. Internal line breaks remain. The multiline
input uses its intrinsic height, within the five-line limit. The conversation
card relies on the system bottom safe area rather than adding another 12-point gap;
the latest line sits above it on the owning page.

Verification for this change: generic iOS Simulator build with four jobs, six
conversation host tests and six system/synchronization host tests. The added speech
test covers the previously untested trailing-newline draft path using the existing
host model, without a connected host. Locked PanelsLaneA fixture captures compare
the bottom spacing and show collapsed Steps. They do not exercise microphone
recognition, keyboard transitions, or live-server behavior.

Detail pages use the native navigation bar. The system back button and left-edge
swipe work, including cancelling partway through; ordinary horizontal content drags
keep their own behavior. Paired marks stage
ownership, separately from a conversation waiting for an answer. Its current field
is shown for reading rather than as a required answer form. Worker
rows give Paired the same attention emphasis as desktop.

Review's embedded reply field keeps the same horizontal alignment before and after
typing. A refused reply can be edited, including its attachments, and those edits
survive relaunch. Sending it again creates a new message identity while keeping
the read boundary of the refused attempt. A saved reply leaves the card at once; the
outgoing card keeps its scroll position through the short fade. Retry gives light feedback; Mark read
gives success feedback. Message and proposal headings share the same
top padding.

## Loading rings

All app loading indicators use the same ring: a two-point stroke, a 30%-opacity
track, and a solid quarter-circle arc, turning once every 900 ms at constant
speed. Conversation items are 12 points; working marks and compact controls are 14; small controls are 16;
other loading states and pull-to-refresh are 20. The colours come from the theme:
accent by default, faint for conversation activity, and ink on filled actions.
Reduce Motion keeps the ring and arc still. Unread dots still take precedence
over working rings, and loading conditions have not changed. The usage meter
remains a determinate progress bar.

Pull-to-refresh keeps SwiftUI's native gesture and async action. A small UIKit
bridge hides the native spokes and places the shared ring in the refresh control.
The simulator tests in `RingSpinnerTests` cover the new risks: ring animation
stopping for Reduce Motion and detachment, and the native refresh bridge keeping
its action and completion behavior. Existing model tests cannot exercise UIKit
layers or SwiftUI's refresh-control hierarchy. These tests reuse the app's unit
test host, stub the refresh work, and require no server or additional browser host.

## Server compatibility

Every native request sends `X-Panels-iOS-Build` from `CFBundleVersion`.
`CURRENT_PROJECT_VERSION` supplies this value in both the checked-in Xcode project
and `project.yml`. Increase it for each TestFlight upload. Build 1 is the first
build with this contract. Earlier headerless builds cannot show the update gate.

The server returns HTTP 426 with `error.code=ios_update_required` when a build is
unsupported. The app then shows “Update Panels from TestFlight” across all screens.
It stops new requests and outbox replay, and keeps drafts and pending identities.
The rejection remains on this device for that server and build, including relaunch.
A different server or a new installed build has a separate compatibility state.
Connection failures do not set this state.

The app reads each ticket’s saved workflow for its fields, stages, and approval
choices. Review cards come from the server's Review queue (`GET /api/review/queue`). The phone splits each
entry into one card per purpose, its proposal, each unread run and its ask, each
with its own identity and timestamp.

The `Native iOS` workflow runs the existing Swift host suites and an unsigned iOS
Simulator build on macOS. It runs when a push to `main` changes `ios/` files, and on manual runs, because GitHub-hosted Mac machines are scarce. A signed device check remains necessary for TestFlight,
Tailscale identity, microphone permissions, and actual APNs delivery.

## Mac execution release compatibility

Ticket detail and Review identify the Ticket's machine. Navigation preserves that identity through generated Ticket wire fields and the native presentation adapter. Ticket and conversation labels use the stored machine name from the shared machines read. A rename reaches open screens through the ordinary resource refresh. Missing names retain the legacy locale label. Historical conversations use their own machine identity before the Ticket's current destination. An unknown or missing machine identity cannot authorize a working mark. Worker rows on Manager pages
use the machine catalogue for identity and scoped health for current activity. A disconnected or
reconciling Mac retains unread messages but shows activity as unknown. The full
conversation and Settings show the last measured contact, rather than treating a
saved running state as proof the Mac is still working. Ticket setup and conversation
model pickers read the Ticket-scoped catalogue, including the server's last offline
copy; Chief and Manager model pickers continue to read the VPS catalogue.

Sends, approval, send-back, queue changes, stopping and read acknowledgments keep
the same Ticket and conversation identities on either machine. Permission and input
requests still direct the reader to the web to answer. The transcript distinguishes
an answer saved on VPS, applied on Mac, and application left unconfirmed. Creating
Tickets or selecting/moving their machine has no native flow yet. Machine installation and executor administration remain on the web.
Settings › Updates offers server updates and a single retry for failed machines. Existing scheduled-task detail
shows the schedule's machine when one is saved.

Usage reads the current date-range summary and refreshes pricing through the rates
endpoint before rescanning. Source failures, unpriced records and cached/unavailable
pricing stay visible. These figures describe the server's recorded CLI sources;
they do not establish a combined Mac/VPS usage total.
Broken Ticket records stay diagnostic rather than preventing the whole list from
loading. A diagnostic detail never offers lifecycle writes.

Push registration remains disabled. Inline attachment parity
remains separate work. The compatibility checks use Foundation host tests, in-memory
HTTP stubs, backend checks and one unsigned generic iOS compile. They do not prove
physical-device behavior or a live Mac/VPS round trip from the iPhone.

The offline and conversation fixture scripts accept `--server-only` for a caller-owned
verification turn. This mode starts only the loopback fixture and writes
`fixture-ready.json` under its output directory. The caller supplies the test runner
environment, assigned device, build products and deadline. Fixture videos default off.
Optional native proof endpoints require the owned device and an active deadline.
Send TERM to the recorded fixture process to close its listeners. This mode permits
one build for multiple fixture cases without another simulator or build host.

## Chief and Manager pages

Each Chief or Manager page can use one chart or checklist block as its headline.
The server computes its status, and `/api/headlines` lists one per holder.
Chief and Manager pages show their authored page with working checklists and manual
charts. Manual charts offer their configured increments, such as Add 100 words.
Chief and Manager pages put their labeled, paged Tickets list immediately after the
title and recap, before authored content. Pages omit empty authored documents,
including their section spacing. Tickets stay in one fixed place and old authored
Tickets blocks do not render.

Ordinary Ticket and Manager files still use the native reader.
Checklist item deadlines can be edited in place. Markdown keeps its links.
Tables keep their headers and rows in one horizontal scroll with aligned columns.
The surrounding page stays at the phone width. The caption stays outside the
scroll, and the left-edge back gesture retains priority. Tables sort without
changing the stored row order. Grids stack on the phone.

Charts have two sizes. Main charts use the web's small presentation. Supporting
charts and extra checklists fold in place; each chart remembers its range and
open state while the app runs. A folding chart stays in place while it closes,
inside the card. A line follows a finger and clears inspection on release. A
bar column is read by press and hold, with a haptic; a slide moves across
columns, and release clears it. A chart works out its readings, scale and
headline once per readings and range, so a press or slide only redraws. Its
popup fits its content and leaves out parts at 0. A stacked column is one bar:
one outline, rounded only at its end, parts edge to edge. A chart split by
project paints each project in its server colour (grey for other codes) and
shows no legend. It draws the same colour steps as the web, in Display P3: bars,
lines and keys at lit; while a column is held, that column at fill and the
others at deep, where other charts fade the others. Rings retain the selected reading. Missing readings stay
missing, and comparisons use the server's supplied summary where one exists.
The server calendar controls deadline colours. Chart, number and checklist motion
uses the shared springs. When the range changes, a line reshapes
from what is on screen while its scale moves on the same spring. Numbers change
with the system's numeric transition, also while a column is held. Reduce Motion makes every change
instant, as on the web.

Page edits do not enter the outbox. Failed edits offer Retry save and Discard
edit. A stale revision cannot replace a newer
page. Manual retries preserve the original request identity, date and value;
the app never retries a measurement write by itself. There is no Saved toast.

Run `ios/scripts/test-offline.sh` for the Foundation checks. That host evaluates
the current web chart catalogue and curve functions as an independent comparison
for the native presentation code; it requires this worktree's web dependencies.
The existing simulator fixture host supports `PANELS_PAGES_SMOKE=1`, which serves a
Chief page with the chart catalogue and a manual chart. Supply an already booted assigned simulator,
a separate task bundle ID, lane lock name and output directory through its
`PANELS_OFFLINE_DEVICE`, `PANELS_OFFLINE_BUNDLE`, `PANELS_OFFLINE_LANE` and
`PANELS_OFFLINE_OUTPUT` settings. It uses loopback data and no live writes.

The one-off update review uses the same loopback fixture and `PanelsReview` scheme.
Run it with the assigned device, separate bundle, lane lock, and worktree output directory:

```sh
PANELS_UPDATES_SMOKE=1 \
PANELS_OFFLINE_TEST=UpdateFlowTests/testUpdateCardAndTargetedRetry \
PANELS_OFFLINE_DEVICE=<booted simulator UDID> PANELS_OFFLINE_BUNDLE=<task bundle ID> \
PANELS_OFFLINE_LANE=<lane lock name> PANELS_OFFLINE_OUTPUT=<worktree output directory> \
ios/scripts/test-offline-simulator.py --review
```

`PANELS_UPDATES_SMOKE=1` serves the update fixture and also starts the connection
control that the expected-restart part needs. No other setting is necessary. The review
captures the Settings row, TestFlight priority, confirmation, failure, and a restart
that starts from another device. Its update writes go only to the loopback fixture.

## Decision notes

Ticket and Review keep Approve and Send back on the protected outbox path. Both
carry the complete note with the exact proposal id and stable operation
identity. The shared server action saves the decision and attributed instruction
together. Full history shows the actual Worker prompt as a system message.

When a current guidance draft exists, the approval sheet displays its exact text
as a read-only note. The confirmation submits that displayed snapshot. It never
adds an undisplayed draft or reads a replacement note after the tap. This adds no
note editor or separate chat send.

Send back preserves whitespace, line breaks, and Unicode. A whitespace-only note
still cannot be sent. The outbox clears a note draft only after an applied receipt,
and only when its text and saved timestamp still match the captured draft. Waiting
and refused decisions retain drafts. Newer edits survive an older
receipt, including edits that restore the same text.

On both Review and the Ticket page the note takes pictures and files through the
shared attachment menu, paste and attachment tray. They are kept beside the note's words
under the same draft identity, so a note started in one place opens in the other.
Approve and Return prepare them first, with the note locked, and the outbox freezes
them into the decision body. An approval with pictures but no words still carries
the note's draft identity. An applied receipt clears them unless they changed since;
a refusal keeps them with the note.

## Video attachments

The plus button opens a menu with Photos, Camera, and Files in conversations and
Review and Ticket notes. Photos opens the system picker for both photos and videos.
Camera can capture either on supported devices. Files opens the system file browser.
The conversation composer also offers Command below a divider. The phone copies the source into its
persistent store before the picker releases it. Drafts and outgoing work keep file
references instead of base64 video bytes.

Clips up to 250 MiB keep their original encoding. Larger clips use the system video
export at 1080p with HEVC, or H.264 when HEVC export is unavailable. The attachment
shows preparation progress. A failed export or an output above 250 MiB leaves an
error on the attachment and retains the draft. Remove or replace it before Send.

The outbox streams the saved file through the same upload service as the web.
A relaunch retains local files and upload checkpoints. Interrupted transfers start
again with a fresh reservation. Once a message or decision submits, retries retain
its identity and final upload references. Decision notes save their captured intent
before upload, then freeze the request before submission. An applied receipt clears
only the captured note. Finished-work expiry releases unowned local files.

Host coverage reuses the offline transport fixture for interrupted transfer and lost
reply recovery. `VideoPreparationTests` covers original preservation, compression,
and an output that still exceeds the limit. The one-off `VideoAttachmentTests` walk
uses the existing conversation fixture and `PanelsReview` scheme. It picks a photo
and a short video from the owned Simulator library and verifies offline Send, relaunch,
and one delivery with both attachments after reconnect. Physical camera capture
belongs on the device checklist.

## Share into Panels

Panels is in the iPhone share sheet. From another app, share a link, up to ten
photos, up to four videos or up to ten files. The `PanelsShare` extension opens a
sheet: a Close button, previews of what was shared (one photo or video large, several as a
four-across grid, a card for a link, text or file), a "Send to" list with the Chief selected
and the active (not settled) Managers below it, and a dock with a note and one
"Send to <name>" button.

The Panels icon starts with the Chief and the last Manager list for this home.
A tap on a person in the suggestions row selects that recipient instead.
For a suggested Manager, Send waits for the current list of active Managers.
If the Manager settled or the suggestion belongs to another home, choose a recipient.
The sheet never redirects that share to the Chief.

[Apple’s share sheet](https://developer.apple.com/documentation/foundation/supporting-suggestions-in-your-app-s-share-extension)
chooses which conversations appear. After the home accepts a message to the Chief or an active Manager,
the app or extension donates an `INSendMessageIntent`. It includes the name, Felt 2 portrait and
a conversation identifier specific to this home. It excludes message text, attachments and the home address.
Both targets declare the intent in `NSUserActivityTypes`. The extension also declares it in `IntentsSupported`.
The app shares the saved names and portrait choices through the same keychain group as the home address.
When the active list loses a Manager, Panels asks iOS to remove that recipient’s interactions.

The sheet shows each item at once. If you press Send before a video is ready, the sheet shows
"Preparing video" and sends when preparation ends. Send never waits for a link title.

Use keyboard dictation to speak a note.

The extension has no settings of its own. The app writes its current home address to a
keychain item each time it opens or changes address, and the extension reads it. Both
targets list the access group `$(AppIdentifierPrefix)com.khushaljagota.panels` and name
it in `PanelsKeychainGroup` in their Info.plist. Open the updated app once before the
first share.

Code in `ios/MessageSending/` builds into both targets: the message and video contracts,
the requests that send a message and upload a video (`MessageTransport`), photo
preparation, video preparation and the file piece. So a share is prepared and sent as the
composer's message is: photos within the 3 MiB photo budget, videos streamed from a file
through a video upload, other files as file pieces, and a link, with any text that comes
with it, in the message text. File pieces travel base64-encoded inside the message, which
the server limits to 20 MiB, so one share carries at most 12 MB of files.

The extension counts compressed photo bytes before it builds the message. It maps
small files when possible and encodes only the final photos as base64. For a resize
or rotation it draws strips of the source into one image to limit peak memory.
It uses the same size limit and JPEG quality choices as the composer. An item that
cannot be prepared shows a warning and stays out; the rest still send.

The sheet sends while it is open and closes once the server accepts the message. It does
not use the app's outbox, which only drains in the foreground app. A failure shows its
reason and Try Again. Try Again reuses the first request body, with the same message
identity and finished uploads, so the server cannot record it twice. New text, another
destination or a refusal makes a new message.

The extension keeps its own client identity and update latch, so the server lists it as a
second iPhone client.

`PanelsShareTests/ShareRetryTests` runs in the offline host package (`test-offline.sh`)
and covers the Try Again rule. The one-off `ShareTargetTests` walk in `PanelsReview`
shares a photo from Photos to a Manager, a video to the Chief and a link from Safari to
the Chief against a test server. It needs `PANELS_SHARE_SERVER_URL`, a photo and a
video in the Simulator library, and an ad hoc signed build (`CODE_SIGNING_ALLOWED=YES
CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=`), because the keychain
group needs entitlements.

## Text entry and navigation

Read-only titles, recaps, messages and Markdown use native text selection and Copy.
Text stays separate from disclosure buttons. Useful row names and configuration
values offer the system edit menu on a long press, while a tap retains the row's
action. Navigation titles keep their native layout and also support text selection.
Static labels and list values enable the system text menu. Copy never submits an
edit or decision. Review pauses its card swipe while native text is selected, so
selection handles cannot skip a card. Text sizes remain unchanged.

The one-off `TextSelectionTests/testCopyTextWithoutLosingNavigation` walk reuses the
`PanelsReview` scheme and `PANELS_ARTIFACT_DOCK_SMOKE=1` fixture. It copies and pastes
real titles, recaps and messages through system menus, then verifies row taps,
Review swipes and list text. Its second walk uses `PANELS_PAGES_SMOKE=1` to copy a
Chief page reading and a native navigation title. These walks add no permanent release
test or fixture host. A stationary long press on a line chart offers native Copy
for its inspected readout. A moving finger retains chart inspection.

Each visible screen owns focus for its conversation fields and decision notes.
Review gives its current card's note, reply or answer field one owner.
In chat and Review, inert background taps clear that screen's focus.
The normal-priority tap gesture lets child text selection, controls, links, and inputs keep their interactions.
Those scroll areas also support interactive keyboard dismissal.

Chat and artifact navigation clear the outgoing screen's focus before the route changes.
A conversation's own push and pop are the exception: its dock to its full page, Back and
the edge swipe. While one of its composers holds the keyboard, the composer that arrives
takes the keyboard, and the keyboard stays up. A canceled swipe leaves it on the page.
The dock under an artifact and a linked conversation page keep the rule above.
When the keyboard closed during these transitions, the composer dropped with it, and the
dock arrived with its placeholder still at the keyboard's height.
Drafts, attachments, and expanded composers, including the page composer, retain their existing content and shape.
