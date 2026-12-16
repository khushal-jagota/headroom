# Saved data and interrupted connections

The phone keeps recently read Review, Ticket, Manager, Chief, and
conversation display in one SwiftData database in Application Support. The
navigation view restores admitted display, including reduced patches.
Conversation display retains bounded history. Saved display remains stale and
supplies neither subscription coverage nor read credit. Fresh subscriptions establish their
own authority. Navigation and conversation owners checkpoint during updates and
on background entry.

The current owner reference in the navigation view selects the conversation on
screen. A replacement or a cleared reference supersedes saved transcript and
outbox IDs, and clears the old display before the next transcript arrives.
Unsent drafts and attachments remain with their owner. Explicit history links
retain their requested conversation and remain read only when it is no longer current.

Saved responses can supply display while fresh reads run. Review builds its cards
from the saved view, and a message or ask card whose read cannot reach the server
uses the phone's saved copy of its last read, so Mark read and an answer still
save. A card whose detail this phone never read acts on the saved view: its Mark read
reads through the conversation's newest message when the view was built, and its ask
comes from the view ([Review](Review.md#cards)). New responses apply
immediately, including changes that move rows. A failed refresh keeps the content
on screen with no note; the next stream event or pull replaces it. A short interruption shows no connection notice. With no saved response, rough blocks appear after 300 milliseconds.

Repeated failures that prove a sustained loss of server contact show one native
full-screen cover above navigation and open sheets. Definite network, host, and DNS
failures need two attempts and eight foreground seconds after the first failure.
Timeouts and lost connections need three attempts and at least 45 foreground seconds
from the first attempt. Existing request timeouts can extend that wait. Background
time does not establish an outage. HTTP responses, including errors, and live
heartbeats clear the cover. TLS and decode errors retain their ordinary handling.

Try again requests a fresh connection attempt. Continue offline restores the same
route and any open sheet, with saved Review cards, artifacts, drafts, and queued
work intact. That choice lasts for the outage, including a background return in
the same app session. A real server response, a new server address, or a fresh
launch resets it. Reconnect attempts and outbox replay continue under the cover.
Covered content earns no read credit. The TestFlight update gate takes precedence
and offers no Continue offline action.

Successful reads publish before serial background cache writes. Bounded pending
work coalesces replacements by server and key. An identical response still refreshes
its saved date. Cache errors remain separate from saved-work errors. Approval
preparation, the approval commit and background delivery writes run off the main
actor. Outbox mutations share one serialized transaction path for sequence
allocation, payload and metadata. Draft writes use the same lock as receipt
cleanup. A plain draft save does not wake saved-work observers.

Responses are bounded to 96 entries and 16 MiB across servers. A response larger
than the budget is not cached. Drafts and outgoing work are separate records and
are never removed by this eviction. Everything is partitioned by server origin;
changing the server address cannot send one server's work to another server.

The store has one schema, in the `PanelsPhoneStore` folder. At launch the app
deletes the older `PanelsPhone` folder with its store and recordings, so drafts and
unsent work from builds before this one are dropped once.

Conversation text and Review notes are saved as
they change. A Review draft belongs to the exact ticket, field, proposal time and
revision. A failed local save is shown in the app; a send cannot clear its composer
until the outgoing work and the composer clear have committed together.

## Artifacts

An artifact that the phone opened keeps a saved copy. The copies are files in the
`Artifacts` folder beside the store, because the response budget is shared by every
screen. A copy holds Markdown, text, HTML, an image or a PDF of up to 10 MiB. An HTML
page's copy also holds the files that the page loaded from its own Ticket or Manager,
such as screenshots and style files. Video, audio, other files and larger files keep no
copy and are read each time.

The viewer draws the saved copy at once, then reads the file again. The server's ETag
answers 304 for an unchanged file; without one, the phone compares the bytes. Only a
changed file draws again, so the scroll position stays. A failed read keeps the copy with
no note. Until a read succeeds, the next connection reads again.

An HTML page always tries the server first, as before: same origin, WebKit's own
streaming, redirects and downloads. A launch or a return to the app, while the app is still
connecting, is not offline. When the page finishes, the reader saves it and the images,
styles and scripts that it loaded from its own Ticket or Manager, off the main thread. A
file whose Content-Length is over the limit is not read, and a read with no such length
stops once it passes the limit. The copy opens only when the load
of the artifact's own page cannot reach the server, or at once while the app is
reconnecting. A failed link inside the page never switches to the copy. The copy loads
through the app's `panels-artifact` scheme, with one host for each server. That scheme
serves only saved files and forwards nothing, so any other request fails quietly. When the
app follows the server again, the same viewer loads the server's page, changed or not. A
file that the server no longer has leaves the copy. When the server no longer has the
artifact itself, its whole copy leaves, and the viewer shows the server's answer.

Known limits:

- The first save of an HTML page reads the page a second time, beside WebKit's own load.
- Files that a page loads after its load event, or that are missing from its resource-timing
  list, are not saved.
- Query strings are ignored, so the same file with different queries shares one copy.
- A file that a page no longer loads stays in its copy until eviction.
- On each return to following the server, a visible copy gives way to the server's page
  before that page is known to load. On a half-open connection, the spinner then shows
  until WebKit's load times out.

All copies stay under 256 MiB, and one page's copy never takes more. The copy opened least
recently leaves first, and a copy not opened for 30 days leaves. Copies are kept per server address. A Ticket's file list is a
saved response, so a Ticket page lists its files offline.

## The outbox

Every message, approval, send-back, mark read, Review recording and ask answer goes
through one outbox. It saves the action first and shows it as done at once. It then
sends it while the app is in the foreground and again by itself: without limit while
the network is down, five times when the server answers 5xx, 408 or 429, then it
fails. A message with a video or photo whose connection drops or times out also fails
after five attempts ("the upload kept dropping"). An unreadable reply fails at once. Activation, a new item and a network
change wake it. After a failed attempt an item
waits 5 seconds, doubling up to 30; that delay lives only in memory, so a relaunch or
a regained network tries again at once. Outside the foreground nothing is sent,
except the one short attempt a [notification reply](NOTIFICATIONS.md) gets.

Each conversation owner (Chief, a Manager, a Ticket), ticket decision, draft and read
point is a lane. One request runs per lane, so an owner's messages and answers go out
in the order they were saved, from any screen, and at most two run per server.

An item is waiting (it looks done), sent, or failed. A recording is the one item
that cannot look done: its words come from the server, so it shows "saved" until
they arrive, and "transcribing" while its request is in flight. A message is sent
once home accepts it. A later refusal, from its transcript row or receipt, marks it
failed, so Try Again works as for a refusal at send. A message
home answers uncertain, or with an answer this build does not know, is sent and
never resent, and shows "Delivery unconfirmed". A failed item leaves its lane,
and only it offers Try Again:

- A failed message gets a red mark in its conversation. Tapping it shows the
  reason with Try Again, Edit and Remove. Edit puts its words and files back in the
  composer and removes it. It is not offered when the message itself went out and
  never settled, because the server may hold it and only Try Again keeps its ID.
  Remove deletes it. Try Again sends the same words again: with a new ID after a
  refusal, naming the refused row so the view folds it, with its own ID otherwise. The
  resend draws where the server records it, as on the web. A Review reply's Try Again does the
  same; after a refusal it sends the card's corrected words. A refused message puts its draft back in the composer if it has no newer draft.
- A refused approval or send-back brings its proposal card back to the front of
  Review with the server's note and the saved note, even when the proposal now
  waits for someone else.
- A recording that cannot be transcribed shows a red mark and offers Retry.

Sent items expire after a day, and so do refused decisions, reads and ask answers,
with their notes. A sent message keeps its day for a late refusal only. It draws in its
conversation until its row arrives or a receipt says that home recorded it. After that, the
conversation shows the server's row alone. The phone keeps each such message ID for two
days, longer than the outbox keeps the message, so a sent message never draws again by itself,
even when its row is outside the loaded window. Cleanup looks up expired entries and removes their index entries
and any remaining bodies in one transaction. Refused messages and recordings stay
until the person acts on them.

Reviewer-only and ceiling-only changes, backlog and the other Ticket actions call
the server directly and do not enter the outbox.

## Messages

A message keeps its sender message ID, timestamp, owner, conversation and attachment
bytes. A lost connection or a lost response sends it again with the same ID, and the
server drops the repeat. This holds for a first message too: it has no conversation
ID, the server starts the conversation once, and a server test proves that for
Chief, Ticket and Manager. If that conversation is reset between attempts, the
repeat lands in the new one. Later messages that were never sent join the
conversation the first message created. A refused first message leaves no
conversation, so later messages start their own. Its start can also be refused after
home accepted it, so Try Again of a message saved without a conversation sends it
without one: it joins or starts the current conversation.

The server can hold a message, for example one that names a model, until the turn
ends. The conversation shows held messages above the composer with the server's
reason, Steer in and removal.

## Video attachments

Videos save as files beside the phone store before they enter the outbox. Their
saved references are relative to that store, so a changed app-container path does
not break a queued video. A launch sweep removes copies that no saved draft or
outbox item names. Removing an attachment leaves its file until that sweep, so
another open composer can still use it. If two views of the same note draft stay
open, an edit from a stale view can rarely overwrite a video added to that draft
in the background. The next launch sweep can then reclaim the unreferenced file.

Clips over 250 MiB receive a system 1080p export on the phone before upload.
An export that fails or remains too large stays on the attachment with its draft.

A cancelled or timed-out upload restarts from zero. If the saved video file is gone,
the message fails at once without Try Again, and Edit brings back the rest of it. An upload still marked
`transferring` after a lost response is sent again. The final message and decision
keep their identities across these retries.

## Reads

Mark read, from a Review card or an open conversation, moves the read point on
screen at once and joins the outbox. Each conversation keeps one waiting read, at
the highest point. A Review message card leaves at once and stays hidden until the
server's read point catches up; a newer message brings it back.

## Decisions

An approval or send-back freezes its command, with its note's pictures and files,
its operation ID and exact body bytes once, with the proposal's field, proposal id and
creation time. Before every submit it
checks its receipt. A receipt settles it: applied is done, refused restores the
proposal with the server's note. Only an explicit absence permits a submit, with the
same operation ID and frozen bytes. The server commits the decision and its receipt
in one transaction, or refuses it without changing the proposal. A receipt confirms
the recorded decision, not delivery to an agent's prompt. A decision note's words and
pictures clear only after an applied receipt, and only if they have not changed since.

## Ask answers

An answer to an agent's ask is an outbox kind (`Outbox.enqueueAskAnswer`); Review's
ask card saves its answers through it and leaves at once. After a refusal (its fate or a
4xx) or a lost response, the phone looks up the answer's receipt first. A receipt
means it landed. A lost response with no receipt sends the answer again with the
same operation ID, and so does Try Again. A refusal with no receipt sends it again
later while the conversation shows the ask still waiting, or cannot be read. Once the
ask is gone, in one transaction the answer becomes one ordinary message,
`Answer to "<question>": <chosen answer>`, whose ID is derived from the answer's
operation ID, so it cannot be sent twice.

## Review recordings

A Review recording is saved to a file with its outbox item before recording
starts. Stopping or leaving the composer keeps the audio. The outbox transcribes it;
the words and the finished item commit together before the file is deleted.
Explicit discard removes the audio. Conversation dictation uses the separate Speech
path.

## Chief and Manager pages

Chief and Manager pages retain accepted readings and unfinished text or manual commands while
the app runs. These edits use the holder page and measure APIs directly, outside the
outbox, and never replay by themselves. A failed manual write keeps its exact
request identity and payload for an explicit retry. Conflicts load the accepted
reading and require discarding the old edit before a new write. A failed page edit
keeps its captured revision; Retry save cannot overwrite a newer server page.
Messages from these pages go through their holder's conversation.

## Verification

Run `ios/scripts/test-offline.sh` for host tests. They cover cache eviction against
saved work, artifact copies by size, age and server, server separation, the shared composer clear, each kind landing once
across a lost connection, a lost response and a relaunch, mark read coalescing, the
ask answer receipt rule and the refused-message mark.

`PANELS_OFFLINE_OUTPUT=/absolute/evidence/path ios/scripts/test-offline-simulator.py`
runs the UI-test target against one localhost stub that can drop connections and
responses, then relaunches the app. It proves what host tests cannot: real controls,
process termination and the restored screen after relaunch. It runs on an already
booted lane under its lock, uses a separate test bundle, and never calls the live
Panels server.

The outage cover keeps its explanation short: “Panels can’t reach the server. Check that Tailscale is connected.” Open Tailscale queries the `tailscale://` scheme and opens it only when iOS reports a handler. That scheme is undocumented by Tailscale. Otherwise the action opens Tailscale’s App Store page, which offers Open when the app is installed. Panels cannot inspect Tailscale’s connection state.
