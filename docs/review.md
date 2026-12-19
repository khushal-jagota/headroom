# Review

Review shows everything waiting on the owner, oldest first.

## What it holds

- **Proposals parked for the owner.** The holder determines where the proposal appears. The owner, Chief and current Manager can decide it. See [Ticket lifecycle](tickets.md).
- **Unread messages to the owner** from a Ticket’s current conversation, a Manager, or Chief.
- **Asks for the owner.** Anyone above the work can answer a question or permission request. Both end with the turn. A [key request](credentials.md) can outlast it.

Review uses the same current conversation as replies. After a Worker restart, reset or machine move, old messages and asks stay in **Earlier conversations**, read-only. Only the original conversation can receive a key request’s outcome. The new Worker must ask again if needed. Proposals stay with the Ticket.

The browser, desktop app and `panels review` count one card per Ticket, dated by its oldest item. Each Manager or Chief conversation gets one card for unread messages and one for an open ask. The first unread message dates the message card. The ask takes the time the agent raised it. The badge and command line count both new and skipped cards. The iPhone and Live Activity count each proposal, group of unread messages and ask separately.

The [Ticket rules](tickets.md) decide what qualifies. Done and backlogged Tickets contribute nothing. A block holds proposals and unread messages out of Review and its count. Open questions, permission requests and key requests stay. When the last blocker clears, only undecided proposals and still-unread messages return. A [settled Manager](managers.md) hides its own and its Tickets' messages and requests. Eligible child proposals stay.

## How it works

One server read supplies the queue to all devices and the command line. The navigation index identifies what waits and when. The server applies the owner's skips and counts new and skipped cards. It follows the ordinary revision check, so every open screen moves when anything that Review shows is written. Actions use the ordinary writers: decisions use the decide command, replies use Send Message, read marks update the conversation, and answers use the conversation's own answer routes. Each action clears only what that card showed. A card takes one snapshot of its messages when it comes on screen. A message that arrives while it is open is not on it: Mark read, a reply and Skip leave that message new, also from the bar under a file, and it comes back as a card of its own. The owner selects what Review shows. Open Review for the final page. Select Review new or Review skipped to start a pass. Skip or finish a card to move to the next one. The card on screen stays that card until the person acts or it leaves the queue. The next card is the oldest one still waiting at that moment, and that choice stays when the queue refreshes. The final page stays until the owner starts a pass: new work raises its count and offers Review new. A message that arrives while a reply to its conversation goes is new work, and it waits in the queue.

In one browser tab, Review, workspace pages, and file previews share the text in each [composer](conversations.md#one-composer). A reply belongs to a Ticket, Manager, or Chief. Each proposal and each question has its own draft. Skip and reload keep the text. A successful send or decision clears only the submitted text. A refusal or an uncertain result keeps it.

Approve and Send it back both take the note and its files. The controls stay below an open artifact. Replies, notes, and typed answers accept the same files, including videos. Text entry never chooses a proposal decision. Both decisions name the displayed proposal id, so a replacement proposal cannot receive the old decision. Skipping a card puts it on the owner's skipped list, which every device shares. See [Skipped cards](#skipped-cards).

Approve and Send back submit the complete note with the exact visible proposal. The successful decision saves one attributed instruction for the Worker. A stale proposal fails without a success message. Retries keep the same decision identity and cannot duplicate the decision or its instruction.

The conversation system delivers that instruction as the start of the Worker's next opener. The opener records each decision: what was decided, on which field, by whom, and the note. The conversation shows each decision as its own row and folds the Worker brief after it. The owner's decisions with a note show in Focus and Full. Decisions by the Chief or a Manager, and decisions without a note, show in Full only. A busy Worker receives it through the existing queue. Queue admission does not prove receipt. Undelivered notes survive stage changes and restart. An uncertain delivery stops automatic replay. The existing explicit Worker Restart authorizes recovery, including another attempt when the previous delivery remains uncertain.

Protected decision operations retain the exact command and its outcome with the Ticket transition. The receipt includes the submitted note. A lost response can be recovered without a second decision. A receipt proves the transition, not delivery of a note or guidance into a conversation. Send-back guidance and approval notes must fit the canonical limit before any receipt stores them. Receipt lookup reveals only the caller’s own operations. Unknown and other actors’ operations return the same supported absence. A new operation can change the Ticket, so submission refuses an unavailable identity without exposing its saved contents.

The browser and iPhone use this same route. The browser saves unresolved decisions across closed tabs and checks their receipts when it opens again. An uncertain result retains the original decision and blocks a conflicting choice. A changed proposal requires another review. Its replacement card keeps the refusal visible beside the proposal.

An ask shows in the same card style as a proposal. A permission ask answers with one click on its options. A question shows its numbered options and a field for the owner's answer, and Send answer submits them. A key request shows the same form as in its conversation. The ask itself is read from its conversation, and a key request from the conversation record. A card leaves when its own answer closes the ask, or when the queue no longer holds it. It never leaves because its read finds no ask, so the screen counts what the badge counts. The queue carries the waiting ask, while it is still open and 4 KB or less, and the sequence of the newest message to the owner, so the phone can act offline on a card it never read. The phone's outbox can send each answer with an operation ID and resend it, because the server returns the saved fate for a repeat ([conversations](conversations.md#models-and-asks)). Answering removes only that part of the card. The agent then continues, and a second ask in the same turn shows in its place.

If the index is unreliable, Review says “Unavailable.” If a queue refresh fails, the browser keeps the open card and file in place. The final page shows “Unavailable” until a successful read restores the counts and return buttons.

On iPhone, Review and its badge share a snapshot of saved outgoing work. If the phone learns of a replacement before the queue refreshes, the open card becomes read-only. Its messages and draft stay intact.

## Skipped cards

The server keeps one skipped list for the owner, and the browser, the desktop app and the iPhone all use it. A skip on one device skips the card on every device, and a card that becomes new again is new on every device. The iPhone skips each of its cards on its own, because it splits a Ticket into cards; see [Review on iOS](../ios/Review.md). The list has no owner part on purpose: Panels has one owner per server.

A device sends the mark from the card to `POST /api/review-skips`. The server keeps each skipped request and the latest proposal and message marks. A retry or a skip from another device cannot undo a skip. Each write discards skips for resolved cards. A temporary block preserves skips for the held items. The owner and Chief can skip cards. The server holds at most 500 skips.

A skip goes into the device's unsent skips first, and the device sends them at once. Unsent skips survive a reload or a relaunch, so a skip made offline is sent when the server answers again. A skip the server refuses is dropped. The page shows the server's skipped flags, and an unsent skip hides only the exact mark that it skipped. Browser tabs share unsent skips for each server. The browser saves each Ticket or conversation separately, so a skip in one tab cannot erase another Ticket’s skip. Unsent skips of a server that nobody has used for 30 days are removed. If storage is blocked, unsent skips last for the visit only.

Review has two passes. "Review new" shows new cards. "Review skipped" shows skipped cards. The button stands in the top band of each card, with the count. In the skipped pass it reads "Review new". The final page offers both buttons when both kinds wait. Each pass keeps its order while the owner goes through it: a skip hides the card and moves nothing.

A skip remembers the proposal, the newest message in each conversation and the exact request on the card. Only a new proposal, message or request brings the card back. The server checks each part. After a decision, the browser and desktop app count only the parts that remain, even before the next refresh.

A permission question can take priority over an earlier key request. If you skip the question, the unseen key request still appears as new when the turn ends.

A skip also remembers whether it covered every card of its Ticket. The browser shows one card per Ticket, so its skips always do. The iPhone can skip one card of a Ticket and leave the others.

The queue comes whole, with no windows and no tail reads, so the counts are exact however many cards are skipped. A skipped card that changed is new again on the next read, and the count moves with it.

## Where it shows up

Review is a primary destination in the browser, with a count, and the root page on iPhone. The final page summarizes new and skipped items, shows active agents, and lets the owner message or open Chief and return to the new or the skipped cards. Its composer shares Chief’s draft. In the browser, replies use the same [send and queue behavior](conversations.md#how-a-send-works) as conversations: a review reply steers into the running turn, so a busy agent gets it at once. A model change, a backend that cannot steer, a refused steer or an offline machine can hold the reply. A reply with attachments follows the same file preparation and queue rules as a conversation send. A reply is done when home accepts it, held or not. It is not drawn on the card while it goes. The box keeps its words, greyed, and takes no keys until the send answers, so a stray key cannot hold the card. Its send button spins, then shows a green tick at acceptance, a red cross when it was refused, or an amber question mark when it may not have arrived, and a refused or uncertain reply returns to the box. A message card leaves about half a second after the tick, even while the turn runs. The reply then lives in the destination's sent-message ledger, as any other send does, until its row arrives. A failure after acceptance shows in the recipient's conversation, as a refused or uncertain message with Try again and Edit. Where the box stays on screen, such as the final page or the bar under an open file, it says "Queued. It goes when Chief finishes its turn." for as long as home holds the reply. Skip and Open conversation let the owner move on. Panels checks for a lost response by message ID. Try Again stays tied to the original destination, and Edit returns a refused reply to the draft. An interrupted upload can return to the draft so the owner can attach the file again. The browser asks for Chief's current conversation at each send, so a message still reaches Chief after it starts a new conversation. The iPhone sends without a conversation ID, so the server delivers to Chief's current conversation, and a resend with the same ID lands once. Agents read the same queue with `panels review`. [Notifications](notifications.md) are a separate path. They tell the owner when a new item needs attention and link to the Ticket.

A file linked from a card opens over that card, inside Review. Under it stand the controls of what held the link: the note, Send it back and Approve for a proposal, or the reply for a message. They are the card's own controls and keep the same note. The file's bar has the viewer's Back, Forward, Open outside and Close, as on a Ticket (see [the desktop app](desktop.md#links-and-the-artifact-viewer)). Close or Escape returns to the card. While a decision or reply is sending, the file stays and its bar is busy. When it succeeds, the file fades back to the same card, which holds still for a moment and then moves as it would with no file: a finished card leaves, and a decision that leaves part of the card, such as a decided proposal with messages still waiting, takes only that part away. Skip does the same without the wait. A refused or uncertain decision or reply keeps the file open and shows the warning in its bar. The draft stays editable. If a decision is uncertain, Check decision follows the original submission before another decision can go out. A decided card leaves before the queue's refresh confirms it. A reload shows the card without the file. The iPhone app has its own file viewer and does not show this.

## How it moves

Review moves like one deck of cards. A card that is done or skipped leaves to the left, and the next card arrives from the right while it leaves. Review prepares the next card in advance. It reuses each part only if it still matches the queue. If the reader moves on early, the title and available parts appear right away. The rest appear as they arrive. The final screen arrives the same way, and so does the way back from the final screen: every move comes in from the right. Wider than a phone, a file fades in over the whole window and fades out to the card, and the card moves only after it has gone. On a phone a file is a layer on the other axis: it rises to open and drops to close, and a decision that finishes the card sends the file to the left with it. On a Ticket with a proposal and messages, a decided part leaves to the left and the rest of the card closes the gap. The leaving card is the real card, held where it stood until it has gone. Every move runs on the move spring of the [motion engine](design.md#motion). A move that starts while another is under way starts from where the card is and how fast it goes, so nothing waits and nothing jumps. With reduced motion every change is a short fade, and a file appears and goes at once.

The Ticket page follows the same rule. A file linked from its proposal opens with the note and decisions in place of the conversation. A file linked from anywhere else keeps the conversation under it.

## Decisions that shape it

- **Review is derived, not stored.** It cannot drift from the proposals and messages it shows.
- **Only what is addressed to the owner.** Supervisors handle what is addressed to them, so the owner's queue stays short. An ask is addressed to the owner because no agent can answer it.
- **Fail closed.** An unknown queue is shown as unknown, never as empty.

## Code

- `server/navigation/`: the index, Review membership (`views/review.ts`) and card order (`logic/review_cards.ts`). `views/review_cards.ts` builds the one Review queue read, with skips, marks and counts.
- `web/src/routes/ReviewRoute.svelte` and `web/src/components/Review*.svelte`: the pass and its cards. `web/src/lib/review/shown.ts` owns what is shown, a card or the final page. `ReviewAskCard.svelte` draws and answers an ask.
- `web/src/lib/review/deckMotion.ts`: the moves, and `web/src/components/ReviewDeck.svelte`, which holds the one thing on screen.
- `ios/Panels/Features/Review/`: the native pass and its saved-work snapshot.

_Last verified: 2026-12-18._
