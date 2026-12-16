# Review on iOS

Review is the root at launch and opens on its summary. Each card has one
purpose: a proposal, one conversation's unread run, or an agent's ask.

## The queue

The queue comes directly from the server-owned `GET /api/review/queue` resource (`ReviewResources.queue`), which `ResourceOwner` caches offline in `LocalStore` and refreshes via version probing on every change signal; desktop and web read the exact same endpoint. The server admits one entry per Ticket (its proposal, unread conversations, and ask) and one per Manager or Chief conversation (its unread run and ask), with per-part `skipped` flags and stamped `skip_mark`s already evaluated on the server. The phone flattens each entry into atomic cards in server order: the proposal, then each unread run, then the ask. The Sidebar badge uses `counts.review` from the navigation view (falling back to the queue's entry total) minus Ticket entries whose only wait is a proposal with a waiting outbox decision. When the server returns `available: false`, Review fails closed and displays "Unavailable." instead of "All clear."

The shell owns Review's session and keeps it current wherever the owner is. The card on
screen is always in the latest queue: when the server drops it, because it was
read, decided, answered, or settled elsewhere, the next card shows. A later refresh that adds
older work leaves the shown card in place. Only three things keep a card the queue
no longer holds:

- its own exit, while the card fades after the owner handled it here;
- a refused decision, which comes back to the front with the server's reason and
  the saved note, even when its proposal now waits for someone else. Outside the
  queue it comes back only while the navigation view shows that exact proposal still waiting.
  Each refusal comes forward once; Skip moves on;
- a proposal that moved to another reviewer while on screen. It stays as a notice
  that says who reviews it now, its actions are off, and Skip or the swipe moves on.
  A move the owner makes from the card's own Reviewer sheet takes the card away.

A card handled here stays hidden until its saved work or the server queue hides it, so it
never shows again before then; a refusal brings it back. A saved mark read or reply hides a
message card only while its read bound covers the server's `latest_sequence` (never when a newer
message arrived or `latest_sequence` is nil). A refusal or a move that happens while the owner is
elsewhere just waits for the summary screen.

Skip follows the web's rule (see [Review](../docs/review.md)), with the differences below. The
server evaluates all accepted skips on `GET /api/review/queue` and stamps each card's `skip_mark`,
so a skip on any device skips the same card everywhere across the entire queue with no window cap.
Review has two passes. Review new shows the cards that are not skipped. Review skipped shows the
cards that were skipped when the pass began.

- **Per card.** The phone splits a Ticket into cards, so it sends that card's server-stamped
  `skip_mark` to `POST /api/review-skips`. Its message mark stops at the newest message the card
  showed, so a message that arrived while the card was open stays new. A new message brings back
  only its message card; a skipped proposal on the same Ticket stays skipped.
- **Instant passes.** Because `GET /api/review/queue` returns the whole server-evaluated queue,
  switching between Review new and Review skipped is synchronous with no tail-window reads or hold
  timers.
- **Offline buffer.** The phone persists only skips that have not reached `POST /api/review-skips`
  yet, keyed per server installation. An offline skip hides its exact card mark across relaunches
  and flushes when the connection recovers; a 4xx-refused skip is dropped. Once accepted, the
  unsent entry clears and `/api/review/queue` refreshes. Unsent skips untouched for 30 days are
  removed.
- **Installations.** When the server's installation changes during a run, Review returns
  to its summary and starts over with that installation's pending skips.
- **Counts.** Each card counts as skipped when the server marked it `skipped` or an unsent local
  skip still covers its mark. A card skipped in this pass that gains a newer part counts as new,
  though the active pass still hides it.

## Summary screen

At launch and when Sidebar Review, a Review notification or the Live Activity opens Review,
the summary shows. Select Review new or Review skipped to start a pass.
A Sidebar selection clears Review’s pushed page path. Ticket-specific links still open the Ticket. The summary also shows after
the last card and when a card left the queue while the app was away. Otherwise leaving
and returning to the app keeps the same card, and a page or artifact opened from a card
returns to it. Offline, nothing fresh arrives, so the card stays in place.

Its counts come directly from the server-evaluated cards (minus any handled outbox work and with
any unsent local skips applied). It reads, in two tones at one upper-centre baseline:

| State | Lines | Buttons |
| --- | --- | --- |
| New and skipped | `3 to review.` / `1 new, 2 skipped.` | Review new, Review skipped |
| Skipped only | `2 skipped.` / `Nothing new.` | Review skipped |
| New only | `2 new.` / `Ready to review.` | Review new |
| Clear | `All clear.` / `Nothing to review.` | none |
| Unavailable | `Unavailable.` / `Review can’t load right now.` | none |

The buttons use the quiet charcoal fill, never the accent. In a card's top bar, beside
Open ticket, the new pass offers `Review skipped (n)` and the skipped pass offers
`Review new`. A plain line, `4 agents
working right now`, sits above the composer when agents are working; without it
nothing moves. The count is `running_conversations` from the navigation view, and
the line hides while that view is not current. Open Chief sits in the top bar. Message Chief is anchored at the
bottom and shares Chief's draft text and attachments. One outbox save queues the
message and clears the captured draft if it still matches. A failed save leaves
the draft in the editor. The server sends the message to Chief's current
conversation or starts one. Review reads delivery status from the outbox index.
If that read fails, the draft stays editable and Retry checks status again.
A refusal restores the draft if no newer edit exists. If a send stops without
a reply that settles it, Retry send uses the original message and ID. Pull down
to refresh works on the summary and on every card.

The same two lines appear outside the app as the Review Live Activity. The server counts the cards new and skipped from the shared skips, and the activity says them in the same words (`ReviewCountWording`). See [Notifications](NOTIFICATIONS.md#review-live-activity).

## Cards

Every card has its title and recap, its content, and its controls docked at the
bottom. The top bar holds Open ticket for a Ticket's card, or Open conversation for
a Manager's or the Chief's. Review uses the system font throughout and two button
tiers: the quiet secondary fill and the accent fill with dark ink. Failures show on
the card itself; there are no toasts, banners or connection notes.

Swipe left past 30% of the screen to skip, or use Skip. The swipe never approves.
The card follows a leftward finger drag; releasing short of the threshold returns it
without bounce. Skip fades the card out over 120ms and the next card fades in over
200ms. Reduce Motion keeps direct finger tracking and uses 120ms fades. Writes give
light feedback on submission and success or error feedback on response. Skip gives
a light impact on proposals and selection feedback on messages and asks. Crossing the swipe
threshold gives a light impact.

The next cards are read ahead, three at a time with the shown one: a proposal with its
worker manifest, a message with its unread run, an ask with its wording. Each read is
also saved on the phone. Offline, a message or ask card uses that saved copy, so Mark
read and an answer still save. A card this phone never read acts on the cached
`/api/review/queue` entry instead. Each message carries its newest message sequence to the
owner (`latest_sequence`), and each ask carries its `pending_ask` while it is 4 KB or less.
A message card then shows only its title and recap. Its Mark read reads through that newest
message, so a later message stays unread. This is a deliberate exception to "Mark read
acknowledges only the displayed run": the card shows the run as the queue last saw it. A run
the card did read always bounds Mark read. Reply waits for the run. An ask card shows the
queue's ask and answers it through the outbox, but only in place of no read or a read made
before that ask was raised. The cached ask counts only while the server was last confirmed
under an hour ago. A tap after that puts the card back to waiting. A card kept offline
longer than that waits for the connection, as does a card whose ask is larger than 4 KB.

### Proposal card

The read-only proposal card, shared with the Ticket page, shows the stage on the left
and the reviewer (`You ⌄`) on the right; the reviewer opens the shared Reviewer
sheet. Below it the dock holds the note for the worker with its Attach button and
microphone, then Skip, Return and Approve in one equal-width row. Attach uses the
shared Attach sheet, paste and attachment tray; pictures are prepared as a message's
are, and kept beside the note under the same draft identity. Nothing in it is editable: the owner returns
a proposal with a note. Return is absent for briefs; with no existing worker
conversation it is off and says why. An empty Return focuses the note. Links resolve
against the server address; a managed file opens the in-app viewer and other links
open in the system (`ReviewArtifacts.swift`). Only linked photos and videos also show
inline. While a proposal loads, its card keeps the previous card's height.

The viewer docks the card's own controls below the file: a proposal's note and
decision row, or a message's reply and Mark read, on the card's decision, so a note
typed there is the card's draft. A decision, Return, Skip, reply or Mark read there
follows the card's order: the card is held at the save, a sheet closes first, every
stacked viewer closes, then the queue moves on. When the card stops being the shown
one, as when another card's refusal comes to the front, the viewers close.

The first Approve tap reserves the action and captures the displayed proposal and
note. A final proposal shows progress immediately. For other proposals the tap
opens the shared approval sheet. Its Approved until list and Then reviews control
use the Ticket's saved workflow. Confirming the sheet shows progress while the
phone prepares and saves the decision off the main actor. If the save fails, the
draft stays and the error appears inline.

Review advances after the local save, as soon as any confirmation sheet finishes
dismissing. Delivery and receipt lookup continue in the background.

A decision is saved before its card leaves the screen, with no receipt or status
row. It freezes its canonical command, with the note's pictures and files, its
operation identity and proposal identity once, so every resend is the same bytes.
An applied receipt clears the note and its pictures; a refusal keeps both.
It first looks up the original operation receipt, even if the Ticket already
advanced. Only an explicit receipt absence permits a POST with the same ID and exact
frozen bytes. The server commits the decision and receipt together. A lost response
is followed by another receipt lookup, so it cannot make a second decision. The
receipt confirms the decision, not delivery to an agent's prompt. Approval carries
the exact proposal id that was read; if the proposal changes, Review keeps the unsent
note and requires a reload. Proposal identities include the known proposal id, and saved
decisions mask only that exact proposal id. A newer proposal on the same Ticket does not
inherit an older refusal.

Build 21 reads proposal revisions on the previous server and proposal IDs on the
updated server. A decision uses the request and receipt format of the proposal that
the phone read. A saved revision command without a receipt fails after Update. The
phone keeps its note and requires a new review.

The microphone records AAC locally after permission, then calls the existing
conversation voice-transcription endpoint. Words append to the note. The recording
is saved on disk first, and the outbox transcribes it, including after reconnect or
relaunch. Meanwhile the note reads `saved`; it reads `transcribing`, with a spinner,
only while the request is in flight. A failed transcription keeps the audio and
offers Retry. Explicit discard removes it.

### Message card

A message card shows its `Message` header, then the complete unread run as markdown,
attached images and files, and linked photos and videos inline. The dock holds the
`Reply…` composer with its inline send, then Skip and Mark read. Reply uses the same
composer, attachments and voice controls as Conversation; its draft is separate from
the conversation's and survives Skip and relaunch. The first Send tap captures the
conversation and the last message the card showed. Send shows progress during
preparation. The card can refresh while the reply prepares.

The outbox saves the reply after the app checks that the conversation is still current.
A local save moves Review past the covered run. A save error keeps the draft and
shows the reason. A later message stays in Review even if it shares the same card ID.
The artifact dock uses the last run the card showed. If the card showed no run,
the reply uses a zero read boundary and leaves the messages unread.

A lost connection or response resends the reply with the same
identity, and the server drops the repeat. A refused reply returns to its card with
its words and attachments, and Try Again sends the corrected words under a new
identity with the original read boundary. A refused reply or Mark read brings its
card to the front once per refusal, with its reason; only the conversation's latest
reply or read counts, and a later read point settles it. A reply that gave up may
already be on the server, so Try Again sends it again as it was, under its own identity.

Mark read acknowledges only the displayed run, joins the outbox, and the card leaves
at once until the server's read point catches up. A card read ahead before its
conversation's latest event moved reads its run again as it is shown, with the
read-ahead run on screen meanwhile. An open message card follows the owner's current
conversation: after a replacement it says the conversation is historical, keeps only
Skip, and keeps its draft and displayed run. Open conversation pushes the conversation
page on top of Review; Back returns to the card.

### Ask card

An ask card reads its wording from the conversation, as the web's ask card does
(`pending_user_input` or `pending_permission_ask`). A worker question lists its
options as choices and docks Skip and Send answer. When the question takes words, the
app's shared composer is docked above them, with attachments off; its send answers
too, and words replace a one-answer choice. A permission ask shows its request and docks Skip, Decline and Approve,
which answer with the ask's own reject and allow options. The answer is saved through
`Outbox.enqueueAskAnswer` and the card leaves at once, and stays hidden while the
answer waits to be sent, even after a relaunch. The outbox checks the answer's
receipt and, if the ask is gone, sends it as an ordinary message. If the server
refuses an answer and the ask still waits, the card returns with the reason and
the editable draft. A successful answer clears its draft if it has no newer edits.

A [key request](../docs/credentials.md) is drawn from the view's record, with the
form Chat shows (see [README](README.md)) and "From" with the card's title. It docks
only Skip, because the form has Save and Decline. Both go straight to the server, so
they need the connection. A key request larger than 4 KB is not on the record.

An ask card leaves when its own answer closes the ask, or when the queue drops it.
It never leaves because its read finds no ask. With nothing to show, it says that
the sender waits and docks only Skip.

## Saved work

Review and its badge share a server-specific snapshot of saved decision, mark read
and reply summaries. An outgoing fact change or removal refreshes that indexed query;
queue evaluation reads memory. Draft edits, cache writes and unchanged outgoing saves
do not refresh it. A different server replaces it. Review pauses store reads while its
root is hidden or the app is not active. On return it restores selected reply status
and saved voice drafts.

Deployment status lives in the Panels server row at the top of Settings, which shows
it without opening a page. Deployed expires at the server's valid-until time; expired
progress becomes Reconnecting. A failed or rolled-back deployment stays Problem.

## Focused verification

Host tests run with `ios/scripts/test-offline.sh` and use no server, browser or
Simulator.

- `ReviewQueueTests` checks the queue model: the shown card follows the queue and
  only its exit holds it until an explicit summary selection; the summary after a
  selection and after the open card left while away, but not on a plain return or offline;
  late callbacks after a summary selection, including a reopened card with the same
  identity; server-marked and pending skips, the four summary states, and the two passes;
  a refusal coming to the front once, including one that lands during an exit; the
  reviewer-move notice; and refusal cards built from each proposal's latest saved decision.
- `ReviewSkipsTests` checks the unsent offline skip buffer and session: a pending skip ends
  when its card gains a newer part, wire round-tripping with underscore conversation IDs,
  offline persistence across relaunch, flushing when online, dropping on 4xx refusal,
  fail-closed behavior when `available` is false, new-before-skipped entry, and state reset
  on installation change.
- `NavigationViewTests` checks navigation frame application, Ticket/Manager workspace
  presentation, `/api/review/queue` decoding (preserving underscore conversation keys in
  `skip_mark`, decoding `user_input` and `credential_request` `pending_ask`, fail-closed
  `available: false`, and Review badge calculation), and v8 navigation scope requests.
- `ReviewMessageTests` covers a complete 65-message run, bounded Mark read,
  refusal, relaunch and retry with attachments, a reply that gave up keeping its
  identity on Try Again, Mark read and an ask answer saved from the phone's saved copy
  offline, the same from the window for a card never read, historical send prevention
  and recovery sender attribution. A held read and held delivery check that the first
  tap saves through sequence 66 and that 67 survives the exit on the same card ID.
  The artifact cases check the last shown boundary, a boundary of zero, and a refusal.
- `ReviewDecisionTests` covers approval with the visible proposal id, next gate and
  holder; changed proposals; send-back guidance; a refused decision bringing back its
  note and attachments; voice; and deployment expiry.
- `OutboxRecoveryTests` (in `OfflineTests.swift`) checks that a decision's
  attachments are frozen before sending, resent as the same bytes after a lost
  request, and land once after a lost reply, and that a recording counts as
  transcribing only while its request is in flight.

Simulator checks reuse the offline stub (`ios/scripts/test-offline-simulator.py`) on
an already booted lane under its lock; `PANELS_OFFLINE_DEVICE` names the lane's UDID.
Run `ReviewFinalPageTests/testFirstTapApprovalFeedback` with `--review` and
`PANELS_APPROVAL_FEEDBACK=1` to hold the approval draft read, commit, dismissal and
server receipt independently while checking the real controls.
The permanent `ReviewMessagesTests/testSplitCardsSkipAndReturn` proves what model
tests cannot: on the real SwiftUI host the app opens on the summary, the proposal and
its Ticket's message are separate cards, Skip is per card, the top bar offers
`Review skipped (1)`, Review new leaves the skipped card out, an artifact opened from a card docks its reply with the card's draft and
returns to it, and Review skipped brings the skipped cards back. The same journey checks Sidebar Review from an open card,
and from Chief with a card retained. Its writes change the fixture, so it runs alone on a fresh
stub: `PANELS_OFFLINE_TEST=ReviewMessagesTests/testSplitCardsSkipAndReturn` or
`PANELS_REVIEW_SPLIT=1` selects it and turns on its fixture. A run that shares a stub with another method fails it instead of skipping it.
The runner's default Review messages run selects only the unread-reply method.
`ReviewMessagesTests/testUnreadReplyRefusalQueueAndHistoricalNavigation` reaches
Review through the Sidebar, replies through a refusal and follows the
conversation route. `ReviewQueueScreensTests/testCardsNeverReadActOffline` runs alone
with `PANELS_REVIEW_QUEUE=1` and `--review`. The stub fails every card's conversation
read, then drops every connection and adds a message. Mark read, a question and a
permission are each saved from the window and land once on reconnect, and Mark read
stops before the added message.

The one-off walk `ReviewMessagesTests/testFirstTapReplyWhileUnreadRefreshWaits`
runs with `PANELS_REVIEW_MESSAGES=1` and `--review`. It returns to the message card
under a held read, taps Send once, and checks that the card leaves and the fixture
gets one reply before the read resumes.

Use `PANELS_REVIEW_QUEUE=1` on the offline fixture for a one-off review of
card kinds and summary states. Model tests cover the queue and summary rules.
Simulator evidence does not establish physical-device haptic feel, frame rate,
the microphone or a live transcription provider.

`SidebarNavigationTests/testReviewSelectionClearsRetainedArtifactPath` is a one-off
walk with the split fixture and `--review`. A synthetic notification opens Chief
from an artifact without a Back action. Sidebar Review then discards the retained
path and shows the summary. The walk also checks a bare Review notification after
a card was open. It uses the existing loopback host and no APNs provider.

See [saved data and interrupted connections](Offline.md) for the outbox.
