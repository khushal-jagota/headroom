# Worker steps

A Worker step is one prompt that asks a Ticket's Worker to fill the current stage, or to revise a proposal that was sent back. On a [command stage](#command-stages), the step is one run of the stage's command instead. Each open attempt has a step-opener [need](needs.md), and the mover carries it out. The job is narrow: notice that a Ticket is ready, start its queued attempt, and send that prompt into the Ticket's conversation. It does not watch the turn, decide the proposal, or advance the stage.

That narrowness is the design. A Worker can run for a long time, a person can talk to it in the same conversation, and the stage moves only when a proposal is filed or a parked proposal is decided. See [Ticket lifecycle](tickets.md#how-a-stage-advances).

## What it is made of

- **The readiness decision.** A read-only check of one Ticket that answers "may a step start now?" or names the reason it may not.
- **The Step Attempt.** One try at one stage, and the only control fact a Ticket stores about automatic work. Its states are queued (the step is due), active (its opener went out, or a turn runs for it), waiting (its turn ended without a proposal, or a paired stage had its opener), errored (with a reason), and closed. Only active and waiting alternate; every other move goes forward. A Ticket has at most one open attempt. Each stage entry, send-back, restart, move or retry opens a new one, so an attempt number never repeats. The attempt also holds its opener's message id and dispatch record. One step owner makes every change, from named events through `apply()`: an opener's outcome, the agent runner's report on a turn, a proposal filed or decided, Done, restart and work move. See [Ticket lifecycle](tickets.md#how-status-is-read).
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

A busy conversation does not hold a step back: the conversation holds the opener until the turn ends. If the attempt ends while its opener waits, the opener drops as soon as that change commits, so the queue never shows it and it never arrives after the Worker has moved on. A backlog or a blocker that comes while it waits drops it the same way, and the step opens again when the pause ends. The loop keeps one hand-over per Ticket in flight, with no per-machine hand-over limit.

Automatic starts share the existing gate with supervisor notices and recovery notices. Each destination has its own pacing and pending capacity. Each destination reserves capacity for the Chief and Managers that run there. A busy or absent destination cannot consume another destination's permits.

Positive agent activity or definite refusal releases a slot. A wire write or a local queue position alone does not prove acceptance. Messages behind a turn or quarantine hold no start slot. A Ticket that waits for restart retirement gives up its queue priority so other ready Tickets can start. At dequeue, a combined prompt takes one slot. Active turns have no limit from this gate. Explicit restart requests bypass automatic launch pacing.

Preparation follows launch admission order. An opener held behind a busy turn gives its slot back, and passes launch admission again at dequeue. A deferred preparation loses its place when its Ticket no longer meets readiness.

Automatic admission carries the same stable machine ID as the Ticket. A rename never changes a deferred start or attempt. An absent executor holds no shared slot. Its pending starts retain their attempts and command identities until receipts and ownership evidence settle them. On return, pending starts pass through the gate again. Durable bindings preserve this rule across a home restart. Control commands can pass unfetched deferred work without a new prompt or a change to conversation order.

## How a step is sent

A decision's note is stored on the attempt that the decision opens, and that attempt's opener carries it in one prompt. Notes preserve the actor, action, proposal, and complete note. Pictures and files sent with a note follow its words in the same prompt. A note does not change the stage or authorize further work. Whether it reached the agent is its opener's outcome, which the recipient ledger holds. When an attempt closes before its opener arrived, as after a refusal or a restart, the next attempt carries its notes. An uncertain opener keeps them until an explicit restart, which never replays them automatically. A done Ticket receives no new step, so the notes of the decision that reached Done go nowhere. See [Review](review.md).

A send back or an approval to Done stops a turn that is still running, because the decision replaces that turn's work. The mover interrupts it. The next opener does not wait for the stop: the conversation holds it until the stopped turn ends. A stop names the turn it ends, so a turn that the next opener started keeps running, even when the stop is retried late. Other changes, such as backlog, a block or an ordinary approval, let a running turn finish. Restart, move and delete stop the conversation through their own paths.

One guarded write repeats every readiness check and moves the queued attempt to active, so two passes cannot both win. The loop starts or reuses the conversation and builds its opener from the current Ticket and saved workflow. The step uses Queue mode, so it waits if a turn starts before delivery. Recipient custody saves the opener and its decision notes before native preparation starts. It releases the admission lock at that boundary. Acceptance alone does not complete the attempt or prove a turn started. The recipient restores waiting input after a restart and preserves uncertain attempts without automatic replay.

| Delivery fate | What happens to the attempt |
| --- | --- |
| started, queued, or injected, agent stage | The step counts as started. The attempt stays active. |
| started, queued, or injected, paired opener | The attempt waits, so no second automatic opener is sent. |
| refused because the backend did not start, agent stage | The attempt becomes errored. The failed conversation stays for an explicit restart. |
| any other refusal, or suppressed | The attempt closes and a new queued one opens, so a later pass can try again. |
| uncertain | The attempt becomes errored. Headroom does not resend a prompt that may have arrived. |
| dropped because its need ended | Nothing. Done or a send back already ended the step. |

An outcome that settles later, for example after a restart, reaches the step owner from the recipient ledger in the same write, through the step-opener need that sent it. It changes only the attempt that sent the opener, so a late outcome never touches a newer step.

On an agent stage the agent runner reports each turn in the Ticket's conversation. The conversation record calls it in the write that changes a turn, and it reports through `apply()` against the open attempt. A turn that starts makes the attempt active and stamps it with that turn. When that turn ends without a proposal, the attempt waits; a later turn, such as a person's message, makes it active again. A turn that fails errors the attempt. Only filing a proposal or a decision ends the attempt. A turn of the attempt that compacts the conversation also reports `conversation_compacted`, and the rule set derives a **memory notice** for that compaction, because nothing in the shortened conversation says that the Worker forgot. The mover sends it once, as a steer into the step's running turn. It never wakes an idle Worker: when the turn has ended, the notice goes in the next one. A backlogged Ticket's notice waits until the backlog ends. Panels' own `/compact` after about 50 minutes without activity runs outside any turn of the attempt, so it sends no notice: the Worker was idle, so there is no step to continue. Before a held notice is delivered, `pre_dispatch_validate` checks that its need is still wanted. A step opener keeps its original message; at delivery Panels adds any needed memory note as a separate input, so replay keeps the opener’s identity.

Every Ticket receives its complete workflow guide at kickoff, from its own copy, so a later edit to its Worker type does not change what it reads. Context recovery restores access to that guide. Ordinary later stage prompts identify the current step. A Consequences prompt also carries the completion rule and any report returned for verification. The Worker checks existing results before repeating a side effect. Backlog, blockers, errors, and human engagement requirements still apply.

## Command stages

A command stage's step is one run of its command, not a prompt. The mover starts it in place of an opener, with the same readiness checks, except that a command needs no model. It also waits while the machine's code cannot run commands. It does not wait for the Worker: a command starts when its stage is due, even while the Worker is in a turn. One guarded write makes the attempt active. The run then goes into the machine's mailbox with a context, and the attempt is marked sent in that same write. The context holds the Ticket and stage, the accepted field values, the attempt and its deadline, and the notes of the decision that opened the attempt. It never holds a secret value. See [Executor](executor.md#command-runs) for the run itself.

```
 mover ──► command run in the mailbox ──► machine code runs it
                                                 │
 apply(command_run_ended) ◄── result, by attempt ┘
   pass ──► apply(propose): checks, then the ceiling
   fail ──► errored attempt, one notice to the supervisor
   interrupted, safe to rerun ──► the recovery rule below
```

The home's one receiver judges each result. Exit 0 is a pass: the output is filed as the stage's proposal through the same checks and ceiling as a Worker's, with a link to its run record. A pass with no output files a line that says so. An output too large to carry files its first part and a line that says where it was cut, and the run record keeps the rest. A nonzero exit, a timeout, or a body that a check refuses is a fail. A fail errors the attempt with its reason and run-record link, and the supervisor hears of it once. It never wakes the Worker, because an automatic fix-and-rerun is a loop. An interruption of a command that is safe to rerun goes through the recovery rule below, and the new run gets the same notes. Any other interruption is a fail, so a command that sends or deploys never acts twice by accident. Normally the command files the stage's proposal, but the Worker can file it too. The card shows who proposed it, and a later result from that attempt's run changes nothing.

A send back opens a new attempt, which runs the command again with the note in its context. Restart after a fail runs it again with no note, and leaves the Worker's conversation alone. A send back, Done or a restart that comes while the command still runs stops the run through the mover, and the next run waits until the stopped run reports. Panels refuses a move while a command runs, because the move carries the checkout through Git and the run still changes it. A delete goes ahead at once: it ends the step, and the mover stops the run. The opener of an agent stage that follows a command stage names that stage and its run record, because a row is not the Worker's context.

### Ready commands

A ready command is a command that Panels ships, so a stage can call it by name: `panels ready-command <name>`. It is an ordinary `panels` command in the release, so machine code at the same revision brings it, and the runner treats it like any other command. The context file names the branch the checkout started from, as well as the fields above.

There is one so far. `panels ready-command external-review --agent codex|claude` reviews the Ticket's commits against the merge base with that branch. It runs the named agent's CLI once, without a conversation, with the machine's normal login. The agent's own flags make it read-only: Codex runs in its `read-only` sandbox without user configuration or rules, and Claude runs restricted, with only its Read, Grep and Glob tools. The prompt gives the agent the accepted fields and the patch. A send back's note goes first, as what the human asked the reviewer to focus on. The review is the output, so findings go in the proposal and the ceiling holder decides. Any agent that can review may review, the Worker's own included, though another agent gives a more independent read. The command fails only when the review cannot run: the agent fails, or it returns nothing.

## Where it shows up

The working mark comes from the conversation's one activity value, not the attempt. See [Conversations](conversations.md#what-comes-back-out). A waiting attempt on an agent stage still shows as agent owned while the Ticket waits for a proposal. A Worker can have good reasons to stop, so Panels does not prompt or error it. An errored attempt shows as an error. It also sends one notice to the Ticket's assigned supervisor: the Chief for a Chief ticket, its Manager otherwise. The notice names the reason, for example "could not start (backend_did_not_start)", "delivery uncertain" or a failed turn's summary. A sender whose message is refused sees the reason too, as in `message refused: backend_did_not_start`. Restarting the Worker is the explicit repair. The loop never does it by itself. A restart proves that the old Worker stopped, then reports it through `apply()`: the old attempt closes whatever its state, and a fresh one queues. Only the mover starts it, so the restart's reply says the step is queued, or names what holds it. A turn that someone asked to stop leaves the attempt waiting.

**Recovery.** One rule in the core handles cut-off work. The agent runner reports a turn that ended interrupted, or a turn that the server start proves stopped, as an interruption of its attempt. The attempt closes, and a resume attempt queues for the same stage with the notes that its opener had not yet delivered. The resume opener tells the Worker that its last turn was cut off and why, and asks it to check what the turn left behind before it repeats an external action. A deploy, a home crash, a lost process and an executor restart all reach this same rule. A Ticket that is blocked or backlogged keeps its queued resume until the pause ends. A Ticket at Done, or with a parked proposal, has no open attempt, so nothing resumes. Resumes are capped at two in a row for one step: the next interruption errors the attempt with its reason, and the supervisor hears of it once. A new stage, a send back or a restart starts the count again. A resume opener that the backend refuses also errors the attempt, so a refusal cannot loop. A machine that is away is not an interruption: its turns stay open until it returns and reports them.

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
- `server/runtime/command_step_start.ts`: a command stage's start, and the receiver of its result.
- `server/tickets/data/command_results.ts`: what a run's result does to its attempt.
- `server/ready_commands/`: the ready commands, such as the external reviewer.
- `server/needs/mover.ts`: the mover, which starts each ready step and stops turns.
- `server/runtime/worker_memory.ts`: the memory-loss note's text and message id.
- `server/tickets/data/step_attempts.ts`: the step owner, the only writer of Step Attempts.
- `server/runtime/conversation_start.ts`: starting the conversation and sending.

_Last verified: 2026-12-09._
