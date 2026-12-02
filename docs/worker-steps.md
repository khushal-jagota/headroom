# Worker steps

A Worker step is one prompt that asks a Ticket's Worker to fill the current stage, or to revise a proposal that was sent back. The step loop's job is narrow: notice that a Ticket is ready, claim it, and send that prompt into the Ticket's conversation. It does not watch the turn, decide the proposal, or advance the stage.

That narrowness is the design. A Worker can run for a long time, a person can talk to it in the same conversation, and the stage moves only when a proposal is filed or a parked proposal is decided. See [Ticket lifecycle](tickets.md#how-a-stage-advances).

## What it is made of

- **The readiness decision.** A read-only check of one Ticket that answers "may a step start now?" or names the reason it may not.
- **The worker-step claim.** The only control fact a Ticket stores about automatic work: at rest, out, or errored. See [Ticket lifecycle](tickets.md#how-status-is-read). One step owner makes every change to it, from named events: an opener's outcome, a proposal filed or decided, Done, restart, work move and deploy recovery.
- **The opener fact.** On a stage the person shares with the Worker, a record that this entry onto the stage has had its opening turn.
- **The loop.** A background pass over the Tickets that can start. It offers waiting starts in admission order, then new candidates in database order. It runs readiness, takes the claim, and sends. It skips backlogged Tickets, Tickets at a final Stage, and Tickets whose step is out, failed, or waiting on a proposal before it reads them.

```
 change signal or timer
          │
          ▼
 readiness ──no──► skip
          │yes
 one guarded write: take the claim (and the opener fact)
          │
          ▼
 send the opener in Queue mode ──► fate decides the claim
```

## When a Ticket is ready

All of these must hold:

- It is not backlogged.
- It can run here: its stable destination names the home, or its registered extra destination has a present [executor](executor.md). Away work waits with its machine name.
- The stage is not terminal and has a field for the Worker to fill.
- The Ticket's status is empty. That one check keeps out parked proposals, blockers, a claim already out, and errors.
- On a user-owned stage, this entry onto the stage has not had its opener yet.
- The Ticket's model is enabled. A disabled model shows as the blocker until it is enabled or the choice changes. See [Usage](usage.md).

The ceiling is not a readiness question. It decides what a finished proposal does, not whether the Worker may start. Manager settlement does not gate a step either.

A busy conversation gets no step opener. The loop waits for its turn to end, so an opener never arrives after the Worker has moved on. The loop keeps one hand-over per Ticket in flight, with no per-machine hand-over limit.

Automatic starts share the existing gate with Manager wakes and recovery notices. Each destination has its own pacing and pending capacity. Each destination reserves capacity for the Chief and Managers that run there. A busy or absent destination cannot consume another destination's permits.

Positive agent activity or definite refusal releases a slot. A wire write or a local queue position alone does not prove acceptance. Messages behind a turn or quarantine hold no start slot. A Ticket that waits for restart retirement gives up its queue priority so other ready Tickets can start. At dequeue, a combined prompt takes one slot. Active turns have no limit from this gate. Explicit restart requests bypass automatic launch pacing.

Preparation for an idle conversation follows launch admission order. A busy conversation needs no preparation permit: its queued step passes launch admission at dequeue. A deferred preparation loses its place when its Ticket no longer meets readiness or its conversation becomes busy.

Automatic admission carries the same stable machine ID as the Ticket. A rename never changes a deferred start or claim. An absent executor holds no shared slot. Its pending starts retain their claims and command identities until receipts and ownership evidence settle them. On return, pending starts pass through the gate again. Durable bindings preserve this rule across a home restart. Control commands can pass unfetched deferred work without a new prompt or a change to conversation order.

## How a step is sent

Decision notes travel with the next eligible stage opener in one prompt. They preserve the actor, action, proposal, and complete note. Pictures and files sent with a note follow its words in the same prompt. A note does not change the stage or authorize further work. A note only records that it waits, was sent inside an opener, or is closed. Whether it reached the agent is its opener's outcome, which the recipient ledger holds. A refused or dropped opener returns its notes to wait for the next one. An uncertain one keeps them until an explicit restart, which never replays them automatically. Feedback waits when the next step cannot start, and a done Ticket receives no new step. Reaching done ends the step: the claim rests and every note closes in the same write. See [Review](review.md).

One guarded write repeats every readiness check and takes the claim, so two passes cannot both win. On a user-owned stage, it records the opener fact. The loop starts or reuses the conversation and builds its opener from the current Ticket and saved workflow. The step uses Queue mode, so it waits if a turn starts before delivery. Recipient custody saves the opener and its decision notes before native preparation starts. It releases the admission lock at that boundary. Acceptance alone does not complete the claim or prove a turn started. The recipient restores waiting input after a restart and preserves uncertain attempts without automatic replay.

| Delivery fate | What happens to the claim |
| --- | --- |
| started, queued, or injected, Worker-owned stage | The step counts as started. The claim stays out. |
| started, queued, or injected, user-owned opener | The claim returns to rest. The opener fact stays, so no second automatic opener is sent. |
| refused because the backend did not start, Worker-owned stage | The claim becomes errored. The failed conversation stays for an explicit restart. |
| any other refusal, or suppressed | The claim returns to rest, and a tentative opener is forgotten, so a later pass can try again. |
| uncertain | The claim becomes errored. Headroom does not resend a prompt that may have arrived. |
| dropped because the Ticket is done | Nothing. Done already ended the step. |

An outcome that settles later, for example after a restart, reaches the step owner from the recipient ledger in the same write. It changes only the claim that sent the opener, so a late outcome never touches a newer step.

On a Worker-owned stage the claim stays out until the Worker files a proposal or someone decides the parked one. A turn that merely ends does not give it back. A Worker that was compacted while its step was still out also gets a short memory-loss note, because nothing in its shortened conversation says that it forgot. Panels' own `/compact` after about 50 minutes without activity sends no note: the Worker was idle, so there is no step to continue. That note, like a backlogged Ticket's, waits for the next wake to carry it. Panels records the actual compaction event as the boundary, so later activity and the end of that turn cannot make the same compaction look new. It sends one note per compaction, and counts a note that is still queued or on its way to the agent. Before a queued mid-step note is delivered, Panels checks that the Ticket still has the same conversation and an active step, and that the compaction still needs a note. A step opener keeps its original message; at delivery Panels adds any needed memory note as a separate input, so replay keeps the opener’s identity.

Every Ticket receives its complete workflow guide at kickoff, from its own copy, so a later edit to its Worker type does not change what it reads. Context recovery restores access to that guide. Ordinary later stage prompts identify the current step. A Consequences prompt also carries the completion rule and any report returned for verification. The Worker checks existing results before repeating a side effect. Backlog, blockers, errors, and human engagement requirements still apply.

## Where it shows up

The working mark comes from the conversation's one activity value, not the claim. See [Conversations](conversations.md#what-comes-back-out). When a Worker's run stops on its own with its step out and no proposal, Panels sends it one prompt to continue the Stage or say what blocks it. A live background task, a waiting message, a blocker, an interrupted or failed turn, or a turn that a person or another agent started does not count. If the run goes idle again without a proposal, the claim becomes errored with "stopped without a proposal". An errored claim shows as an error. It also sends one notice to the Ticket's assigned supervisor: the Chief for a Chief ticket, its Manager otherwise. The notice names the reason, for example "could not start (backend_did_not_start)" or "delivery uncertain". A sender whose message is refused sees the reason too, as in `message refused: backend_did_not_start`. Restarting the Worker is the explicit repair. The loop never does it by itself. A restart interruption uses the separate conversation recovery path. If recovery fails or delivery is uncertain, the supervisor receives a notice to inspect the conversation before a restart.

## Decisions that shape it

Database work runs on worker threads, so a database wait does not stop the server. Related start facts share a transaction when no file or process operation separates them. Custody, dispatch, and acceptance retain their separate recovery boundaries. Restart preserves ownership if the old Worker cannot stop. After a proven stop, a configuration failure clears the old link and leaves an errored claim until explicit restart. Automatic work cannot resume with the old settings.

- Start work, then watch only the run's activity. An idle run with an open step is noticed once, then reported.
- Readiness is computed from the record, never stored as its own state.
- A send that may have reached the Worker is never repeated automatically.
- The loop wakes on the [change signal](live-updates.md) and on a timer. The database is the answer, so a missed signal only delays a check.
- Commits in one turn of the event loop share one pass, and the pass runs after the server answers the request that made them. A request does not wait for the scan.
- A pass costs about the same however much history there is. It reads only open Tickets, open decision notes, and one index row for the newest step prompt of each claimed conversation.

## Code

- `server/runtime/worker_step_readiness.ts`: the readiness decision.
- `server/runtime/worker_step_readiness_loop.ts`: the loop and one step's start.
- `server/runtime/worker_memory.ts`: the memory-loss note.
- `server/tickets/data/worker_step.ts`: the step owner, the only writer of the claim.
- `server/runtime/conversation_start.ts`: starting the conversation and sending.

_Last verified: 2026-11-30._
