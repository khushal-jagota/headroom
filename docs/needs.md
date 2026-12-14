# Needs and the mover

A **need** is one thing a runner must do because of a change: send a Worker its next step, tell a Manager that a proposal waits for it, or tell a supervisor that a Worker errored. Needs say *what* must happen. One loop, the **mover**, decides *when*, and hands each need to delivery.

## Where needs come from

Every change to a Ticket goes through the core door, `apply()`, in one SQLite transaction. After each change, one pure rule set looks at the Ticket and lists the needs it must have now. A diff compares that list with the stored rows:

- a need the rules call for, with no row, opens;
- an open or finished need the rules no longer call for goes, and is never sent;
- a notice already handed to delivery moves to `stopping`, and goes once delivery settles it;
- a step already running is the Worker's turn. A send-back without guidance or a move to Done asks the mover to interrupt the turn. A send-back with guidance opens a step that can steer into that turn.

The rule set derives:

- a **step opener**, for each open attempt. It is open while the attempt is queued, in flight while the attempt is active, and done once a Paired stage's opener ran;
- a **review notice**, when a Manager or the Chief holds a parked proposal. If the approval moved, this notice says who moved it;
- an **error alert**, when a supervised Ticket's attempt errors;
- a **memory notice**, when a turn of the open attempt compacted the Worker's conversation. It is keyed by the attempt and the compaction. The mover sends it once, into a running turn of the step, and holds it while the Ticket is in the backlog.

Some events write their notices in the same transaction:

- a [measure source](measures.md) failure, to the Manager or the Chief that is responsible for it;
- an agent's message that the recipient ledger settles as discarded or refused, to its sender, once. Owner messages and Panels' own notices have no such notice;
- a Ticket that moves to another Manager or the Chief, to the new one, unless it made the move. The old one is not told;
- a change of approval holder, to the previous Chief or Manager unless they made the change. The notice names the mover, the new holder, the Ticket and the stage, even before a proposal arrives;
- a Ticket that enters its final Stage, to its Manager or the Chief, unless that agent approved the final proposal.

A Ticket turn that fails errors its attempt, so its supervisor hears of it through the error alert.

A proposal for the owner appears in [Review](review.md) through [attention](attention.md). The owner receives no notice when the review moves to someone else.

## Keys that cannot repeat

Each need has a key for the event that caused it. Step openers and error alerts use the attempt id. Proposal notices use the parked field and its holder. Each move has its own key for the former holder.

Attempt ids never repeat, and a parked field ends when the proposal is decided. A finished need stays as `done` while the rules still call for it, so an unrelated later change, such as a recap edit, finds the row and sends nothing again. When the occasion ends, for example when the proposal is decided, the key goes and so does the row. A proposal after a decision, or a review moved to another holder, is a new key and a new notice. A Worker that files again over its own parked proposal keeps the same key, so its holder does not hear twice.

## The mover

The mover wakes on the [change signal](live-updates.md) and on a slow timer. Outside conditions, such as a free start slot or an idle conversation, only decide when it tries again. They never create needs.

For steps, it starts each ready Ticket's queued attempt and sends its opener, with the decision notes stored on that attempt. See [Worker steps](worker-steps.md). Before that, it interrupts every turn that a change asked to stop.

For notices, it takes every open notice for one recipient and sends them as one message, under one submission id. A Manager or the Chief hears every kind. A Ticket's Worker hears only that its own message did not arrive, and not while its Ticket is backlogged or blocked. A Done Ticket's Worker does not hear it. The [recipient ledger](conversations.md) settles the needs in an agent prompt in the same write. A step opener settles through the ledger too: the ledger names the need's submission, and its fate goes to the attempt through `apply()`. For notices:

- delivered, or uncertain: the notices are done, so a notice that might have arrived is not sent twice;
- refused or dropped: the notices open again after a short wait;
- held behind a running turn or in a Mac mailbox: they stay in flight until the ledger settles.

If a machine is offline, its notices wait briefly so other recipients can get theirs. If an online machine is busy, the mover tries again on the next pass.

When a held message leaves the queue, delivery asks the `pre_dispatch_validate` hook, and the message goes only if every need in it is still wanted. Otherwise it is dropped, and the notices still wanted go in a fresh message. Backlog pauses notices to the current review holder. Former-holder notices, completion notices and error alerts can still go out.

## Decisions that shape it

- **Derive what, signal when.** Ticket state decides which needs exist. Signals and timers only decide when the mover looks.
- **The occasion is the memory.** No per-path "already sent" marks. The need's own row stops a repeat.
- **Delivery owns the outcome.** The mover keeps no batch state. The recipient ledger is the one record of what reached a conversation.

## Code

- `server/needs/logic/derive.ts`: the rule set.
- `server/needs/data.ts`: the diff, the notice writers, and every change to a need.
- `server/needs/mover.ts`: the mover.
- `server/tickets/core/apply.ts`: the observer that runs the diff after each change.

_Last verified: 2026-12-14._
