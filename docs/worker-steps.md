# Worker steps

A Worker step is one prompt that asks a Ticket's Worker to fill the current stage, or to revise a proposal that was sent back. Each open attempt has a step-opener [need](needs.md), and the mover carries it out. The job is narrow: notice that a Ticket is ready, start its queued attempt, and send that prompt into the Ticket's conversation. It does not watch the turn, decide the proposal, or advance the stage.

That narrowness is the design. A Worker can run for a long time, a person can talk to it in the same conversation, and the stage moves only when a proposal is filed or a parked proposal is decided. See [Ticket lifecycle](tickets.md#how-a-stage-advances).

## What it is made of

- **The readiness decision.** A read-only check of one Ticket that answers "may a step start now?" or names the reason it may not.
- **The Step Attempt.** One try at one stage, and the only control fact a Ticket stores about automatic work. Its states are queued (the step is due), active (its opener went out, or a turn runs for it), waiting (its turn ended without a proposal, or a Paired stage had its opener), errored (with a reason), and closed. Only active and waiting alternate; every other move goes forward. A Ticket has at most one open attempt. Each stage entry, send-back, restart, move or retry opens a new one, so an attempt number never repeats. The attempt also holds its opener's message id and dispatch record. One step owner makes every change, from named events through `apply()`: an opener's outcome, the agent runner's report on a turn, a proposal filed or decided, Done, restart and work move. See [Ticket lifecycle](tickets.md#how-status-is-read).
- **The mover.** A background pass over the Tickets whose step opener is open. It offers waiting starts in admission order, then new candidates in database order, taking machines in turn. It runs readiness, starts the attempt, and sends. It skips backlogged Tickets. The same pass sends supervisor notices.

```
 change signal or timer
          │
          ▼
 readiness ──no──► skip
          │yes
 one guarded write: queued attempt becomes active
          │
          ▼
 send the opener in Queue mode ──► fate decides the attempt
```

## When a Ticket is ready

All of these must hold:

- It is not backlogged.
- It can run here: its stable destination names the home, or its registered extra destination has a present [executor](executor.md). Away work waits with its machine name.
- The stage is not terminal and has a field for the Worker to fill.
- The Ticket's status is empty. That one check keeps out parked proposals, blockers, an active attempt, and errors.
- The Ticket has a queued attempt. A waiting attempt already had its opener.
- The Ticket's model is enabled. A disabled model shows as the blocker until it is enabled or the choice changes. See [Usage](usage.md).

The ceiling is not a readiness question. It decides what a finished proposal does, not whether the Worker may start. Manager settlement does not gate a step either.

A regular step opener waits until its conversation is idle. A send-back with guidance can join the turn that already runs. The loop keeps one hand-over per Ticket in flight, with no per-machine hand-over limit.

Automatic starts share the existing gate with supervisor notices and recovery notices. Each destination has its own pacing and pending capacity. Each destination reserves capacity for the Chief and Managers that run there. A busy or absent destination cannot consume another destination's permits.

Positive agent activity or definite refusal releases a slot. A wire write or a local queue position alone does not prove acceptance. Messages behind a turn or quarantine hold no start slot. A Ticket that waits for restart retirement gives up its queue priority so other ready Tickets can start. At dequeue, a combined prompt takes one slot. Active turns have no limit from this gate. Explicit restart requests bypass automatic launch pacing.

Preparation for an idle conversation follows launch admission order. A busy conversation needs no preparation permit: its queued step passes launch admission at dequeue. A deferred preparation loses its place when its Ticket no longer meets readiness or its conversation becomes busy.

Automatic admission carries the same stable machine ID as the Ticket. A rename never changes a deferred start or attempt. An absent executor holds no shared slot. Its pending starts retain their attempts and command identities until receipts and ownership evidence settle them. On return, pending starts pass through the gate again. Durable bindings preserve this rule across a home restart. Control commands can pass unfetched deferred work without a new prompt or a change to conversation order.

## How a step is sent

Panels saves the decision and opens a step in one write. Review returns once that write commits. The step opener carries the full attributed guidance and its attachments. With a running Worker, the opener uses Steer. With an idle Worker, it starts the next step. If a steer must wait, the same prompt remains in the queue.

A replacement proposal needs a confirmed receipt for the applicable send-back. A queued, refused, discarded, or uncertain prompt leaves the proposal gate closed. The recipient ledger settles delivery, and the attempt keeps the receipt with the decision notes. A definite refusal can return the notes for retry. An uncertain result requires an explicit restart before the notes can travel again.

A send-back without guidance or an approval to Done asks the mover to interrupt the current turn. Done opens no new step. See [Review](review.md).

One guarded write repeats every readiness check and moves the queued attempt to active, so two passes cannot both win. The loop starts or reuses the conversation and builds its opener from the current Ticket and saved workflow. The idle path uses Queue mode, so it waits if a turn starts before delivery. Recipient custody saves the opener and its decision notes before native preparation starts. It releases the admission lock at that boundary. Acceptance alone does not complete the attempt or prove a turn started. The recipient restores waiting input after a restart and preserves uncertain attempts without automatic replay.

| Delivery fate | What happens to the attempt |
| --- | --- |
| started, queued, or injected, Worker-owned stage | The step counts as started. The attempt stays active. |
| started or injected, Paired opener | The attempt waits, so no second automatic opener is sent. |
| queued, Paired opener | A send-back with guidance stays active until its receipt. Other queued openers move to waiting. |
| refused because the backend did not start, Worker-owned stage | The attempt becomes errored. The failed conversation stays for an explicit restart. |
| any other refusal, or suppressed | The attempt closes and a new queued one opens, so a later pass can try again. |
| uncertain | The attempt becomes errored. Panels does not resend a prompt that may have arrived. |
| dropped because its need ended | Nothing. Done or a send back already ended the step. |

An outcome that settles later, for example after a restart, reaches the step owner from the recipient ledger in the same write, through the step-opener need that sent it. It changes only the attempt that sent the opener, so a late outcome never touches a newer step.

On a Worker-owned stage the agent runner reports each turn in the Ticket's conversation. The conversation record calls it in the write that changes a turn, and it reports through `apply()` against the open attempt. The attempt follows a turn only after its own opener reaches the conversation. Paired stages leave later turns to the conversation. When that turn ends without a proposal, the attempt waits; a later turn, such as a person's message, makes it active again. A turn that fails errors the attempt. Only filing a proposal or a decision ends the attempt. A turn of the attempt that compacts the conversation also reports `conversation_compacted`, and the rule set derives a **memory notice** for that compaction, because nothing in the shortened conversation says that the Worker forgot. The mover sends it once, as a steer into the step's running turn. It never wakes an idle Worker: when the turn has ended, the notice goes in the next one. A backlogged Ticket's notice waits until the backlog ends. Panels' own `/compact` after about 50 minutes without activity runs outside any turn of the attempt, so it sends no notice: the Worker was idle, so there is no step to continue. Before a held notice is delivered, `pre_dispatch_validate` checks that its need is still wanted. A step opener keeps its original message; at delivery Panels adds any needed memory note as a separate input, so replay keeps the opener’s identity.

The first turn includes the shared skills, the specialist skill and the Ticket’s saved guide. Panels sends matching instructions once. If a specialist rule differs, the Worker sees both versions and follows the saved guide where they conflict. Codex receives the Worker role in its session instructions. Other drivers keep the role in the first message.

Each step opens with the current Brief. If it is too long, the Worker reads it in full through the CLI. Older Tickets without a Brief start with the workflow. After context recovery the Worker reads the Ticket and skills again. Consequences carries the completion rule and any returned report. The Worker checks existing results before it repeats a side effect.

## Where it shows up

The working mark comes from the conversation's one activity value, not the attempt. See [Conversations](conversations.md#what-comes-back-out). A waiting attempt on a Worker-owned stage still shows as agent owned while the Ticket waits for a proposal. A Worker can have good reasons to stop, so Panels does not prompt or error it. An errored attempt shows as an error. It also sends one notice to the Ticket's assigned supervisor: the Chief for a Chief ticket, its Manager otherwise. The notice names the reason, for example "could not start (backend_did_not_start)", "delivery uncertain" or a failed turn's summary. A sender whose message is refused sees the reason too, as in `message refused: backend_did_not_start`. Restarting the Worker is the explicit repair. The loop never does it by itself. A restart proves that the old Worker stopped, then reports it through `apply()`: the old attempt closes whatever its state, and a fresh one queues. Only the mover starts it, so the restart's reply says the step is queued, or names what holds it. A turn that someone asked to stop leaves the attempt waiting.

**Recovery.** One rule in the core handles cut-off work. When the runner reports an interruption, the attempt closes and a resume attempt queues for the same stage. The resume opener carries its undelivered decision notes. It tells the Worker why the turn ended and asks it to inspect the work before it repeats an external action. A deploy, a home crash, a lost process and an executor restart all reach this rule.

An ordinary message with a captured interruption notice can resume the same attempt if it reaches the Worker first. Panels confirms delivery before it retires the queued opener. If the opener still carries undelivered decision notes, it keeps its place. A stage or Worker change prevents the old delivery from taking up a newer attempt. If delivery is refused or uncertain, the Ticket shows the reason and the supervisor hears of it once.

A fresh opener and a compaction notice tell the Worker where to read the current send-back. The decision stays readable after a conversation change, and a delivered reason does not travel again.

A blocked or backlogged Ticket keeps its queued resume until the pause ends. A Ticket at Done or with a parked proposal has no open attempt. After two resumes in a row, another interruption errors the attempt and alerts its supervisor once. A new stage, a send back or a restart resets the count. If a machine is away, its turns stay open until it returns and reports them.

## Decisions that shape it

Database work runs on worker threads, so a database wait does not stop the server. Related start facts share a transaction when no file or process operation separates them. Custody, dispatch, and acceptance retain their separate recovery boundaries. Restart preserves ownership if the old Worker cannot stop. After a proven stop, a configuration failure clears the old link and leaves an errored attempt until explicit restart. Automatic work cannot resume with the old settings.

- Start work, then stop watching. Nothing listens for a turn to end.
- Readiness is computed from the record, never stored as its own state.
- A send that may have reached the Worker is never repeated automatically.
- The mover wakes on the [change signal](live-updates.md) and on a timer. The database is the answer, so a missed signal only delays a check.
- Commits in one turn of the event loop share one pass, and the pass runs after the server answers the request that made them. A request does not wait for the scan.
- A pass costs about the same however much history there is. It reads only open step needs, open Tickets, and one index row for the newest step prompt of each conversation with an active attempt.

## Code

- `server/runtime/worker_step_readiness.ts`: the readiness decision.
- `server/runtime/worker_step_start.ts`: one step's start.
- `server/needs/mover.ts`: the mover, which starts each ready step and stops turns.
- `server/runtime/worker_memory.ts`: the memory-loss note's text and message id.
- `server/tickets/data/step_attempts.ts`: the step owner, the only writer of Step Attempts.
- `server/runtime/conversation_start.ts`: starting the conversation and sending.

_Last verified: 2026-12-14._
