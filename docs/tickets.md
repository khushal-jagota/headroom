# Ticket lifecycle

A Ticket is one piece of work small enough to hand to a single AI Worker. It is the unit Panels can stage, pause, approve, and come back to. Its lifecycle answers one product question for every piece of work: how far may this Worker go before a person has to look?

A new or changed Ticket title can have at most six words, split on spaces. Existing longer titles stay in place and do not prevent other edits.

## What a Ticket is made of

- **Its own workflow.** The Ticket holds its ordered stages, result fields, ownership, and guidance. Creation copies a [preset](worker-types.md) or accepts a custom workflow.
- **Stage text.** Each stage before Done has one blank. Filling it, and having that fill settle, moves the Ticket one stage forward. Brief holds the intake: the original ask, its boundaries, and advice that should stay readable beside the later stages.
- **A ceiling and a holder.** Choose the current stage or a later stage from the Ticket’s workflow. At that stage, the next proposal waits for the holder to review it.
- **An assignment** to Chief or one ordinary Manager. This is who the work sits under.
- **A conversation**, the Worker's only input. Workers send ordinary messages to an explicit recipient, separate from the ceiling holder. See [Conversations](conversations.md).
- **A launch setup**: backend, model, and reasoning, copied from a selected preset or explicitly chosen for custom work, and fixed once the conversation exists.
- **A machine**: the execution destination, chosen at creation and changed by an explicit move.
- **Blockers**, other Tickets that must be Done before this one may start a step.
- **A recap**, the Worker's short status for a person, and **artifacts**, the plans, documents, images, and prototypes the work produced.

A recap is 80 characters at most. The server refuses a recap that names an internal ID: a Ticket or Manager ID, a Git commit hash, or a UUID. The refusal is one line that says what to rewrite. Manager and Chief recaps follow the same rule. Recaps stored before the rule stay as they are, and an empty recap is always allowed.

## How a stage advances

```text
Worker files a proposal for the current stage
                    │
             proposal resolver
                 ceiling decides
                  │         │
             auto-settle   review
                  │         │
                  next stage
```

A proposal waits briefly for a busy database before it changes the record. If that wait expires, the sender receives a retryable refusal. Panels never repeats a proposal commit after an uncertain result.

The creator can submit the initial Brief. After creation, only the Ticket’s own Worker files proposals. The owner, Chief and current Manager can decide them. The proposal resolver is the only writer that makes stage text canonical and moves a stage. Each approval moves one stage.

Approvals set the next ceiling and holder. A custom workflow or Worker type can omit Consequences. Approval of its last stage completes the Ticket. When Consequences is present, the Worker performs authorized follow-through and submits a verified report. If the ceiling is Done, the report settles automatically and the Ticket reaches Done. Otherwise the ceiling holder reviews the report, and acceptance moves the Ticket to Done.

Every new workflow starts at Brief. When a Worker creates a Ticket, it must supply a written Brief and keep the ceiling there. The new Ticket defaults to the same supervisor. A Worker under a Manager can explicitly assign the Ticket to the Chief. The Worker names the owner or the new Ticket’s supervisor as reviewer. The Brief identifies the source Ticket. The source conversation records the new Ticket. Until the reviewer decides the Brief, even a direct message cannot start the new Worker.

Other creators can leave the Brief blank for the new Worker to draft. They can set the initial ceiling at any Stage before Done. A later ceiling lets Panels accept the Brief automatically. The creator holds the review by default only if [eligible](#ceiling-holder-and-assignment). Otherwise the creator must name the owner or the direct supervisor.

Every stage, including a collaborative one, settles through a Worker proposal. A conversation reply never decides it. With **Send it back**, a file alone can explain what to change. The Worker receives the file with the revision request.

The browser, iPhone and CLI use `decide` for approval and send-back. It rejects stale proposal IDs. Each proposal gets a new ID, which changes once per handoff, even an automatic one. If Brief approval includes a new title, Panels saves both changes together or leaves the title and proposal unchanged.

The `api_operations` table keeps commands and outcomes for the Ticket's lifetime. A retry with the same operation ID and command returns the saved result, even after a later rename or Stage advance.

Each settled stage remembers who approved it: a named person or agent, or auto-accepted when it settled below the ceiling. An edit of settled text sends the text it replaces, and the core refuses it if the field changed since. Editing the text clears that approval.

## The core door

Every change to a Ticket goes through `apply()` in one SQLite transaction: create, propose, decide, edit, backlog, block, move, restart, the step and recovery outcomes, the Worker setup that a machine reports, and the startup integrity audit. The writers behind it live in `server/tickets/data/`. A test refuses any other production file that writes a Ticket table or imports a write function. Records of other systems keyed by a Ticket, its workspace and artifact links, are the named exceptions. A proposal body passes the sync checks inside `apply(propose)`; a failed check files nothing and tells the Worker why.

After each writer, `apply()` hands a change list to its observers, in order, in the same transaction. The list names the intent, every Ticket it changed and the time, and holds each Ticket as stored before and after the write. Each intent names its own Tickets. A write that also changes another Ticket, such as a blocker that reaches Done or is deleted, adds that Ticket. The observers are the assignment check (a Ticket belongs to the Chief or to one Manager), attention, [needs](needs.md), the Ticket workspace's cleanup clock and field revisions, conversation history, Signal sources, artifact links, navigation, and the revision that an open Ticket page reads. No writer calls them, and a screen sees what they keep with the write. A saved Ticket that no longer loads keeps the needs and attention it had until it loads again. No SQLite trigger sits on a Ticket table. The turn rules control who can start a turn and which changes stop one.

## Ceiling, holder, and assignment

These are three separate facts.

- The **assignment** says where the work sits in the Workspace, and so which Manager stands above it.
- The **holder** says who is on the hook to look when a proposal parks: the owner, Chief for a Chief-assigned Ticket, or the assigned Manager. A parked proposal for the owner appears in [Review](review.md). One for Chief or a Manager arrives in that agent's conversation as a real prompt. See [Managers and Chief](managers.md).
- **Who may approve** is wider than the holder. Anyone who stands above the Ticket may approve or send back. See [Who may act](authority.md).

Moving a Ticket to another Manager can make the old holder illegal. Then the holder returns to the owner unless the move names a new one.

## How status is read

A Ticket stores one control fact, its open Step Attempt: queued, active, waiting, errored, or none. [Worker steps](worker-steps.md) owns it. Everything a person calls status is derived on read, in this order: awaiting approval (never while an unfinished blocker is open), errored, agent owned (an attempt is active), blocked (at rest behind an unfinished blocker), and empty (ready for the next step). A Ticket with a parked proposal and an unfinished blocker reads blocked. The proposal stays on the Ticket and returns to Review, the sidebar and notifications when the last blocker is Done. Ticket reads show the name and recap first, then status, live Worker state, stage, and any gate or unanswered question. The API value `agent_owned` and the human label “Agent owned” mean that an attempt is active. Native and desktop clients must update before this server release. Updated clients also accept the former value `agent` during rollout and in historical decision receipts. The conversation supplies the live state, so an attempt can stay active while its Worker is idle. Consequences uses these same activity and status facts. It has no separate waiting group.

The server also decides where each Ticket stands: its group, its need word, who holds a parked proposal, and the Worker state. One rule in `server/tickets/logic/status_presentation.ts` decides this from the status, the Stage and the conversation's facts. The sidebar, the Manager and Chief pages, the Ticket page, Review, the iPhone and the command line show what it decides, and none decides again.

A completed Ticket counts once under Done, even if it still has a pause. Only unfinished Tickets count as Backlogged. A broken record counts as active.

For active Tickets, the server checks blockers first, then record errors, owner proposals, questions, Paired Stages, agent proposals, failed turns and Worker activity. A parked proposal outranks a running or failed turn, so a row moves once when its Worker files. A Ticket that is ready for its next step stands in Agent owned, because the wakeup system starts that step. It never reads as Empty between Stages. If its machine is away, its row says that it waits for that machine.

When a busy Worker needs permission, the Ticket heading and sidebar preview both show who must answer.

The Manager and Chief pages show active Tickets with unfinished blockers under **Blocked**, even at Brief. The CLI reports **Blocked** as their need. The sidebar hides them. Assignment and approval alerts pause. [Review](review.md) holds their proposals and unread messages until the last blocker clears. Explicit requests still need an answer. Blocking leaves the current turn, its spinner and the activity count alone.

The navigation index stores each Ticket's derived status with its other facts, in the same transaction as each write. Ticket and Manager list reads take status from there instead of deriving it again for every Ticket. See [Live screens](live-updates.md).

Lists and the command line also give each Ticket one need word: what it waits on, and from whom. A paused or completed Ticket never counts as waiting on anyone. See [the command line](cli.md).

A parked proposal remains actionable even if an older attempt is errored. An errored attempt stops automatic progress. Restart the Worker for explicit repair. A restart first kills the Ticket's conversation. After a successful kill, it unlinks the conversation, opens a new attempt, and starts a fresh step. The attempt does not determine whether a restart can proceed. A revision also starts in a fresh conversation. Its undelivered decision notes carry over. The old conversation stays readable with `panels ticket history --previous`. The automatic loop can start the fresh step before the restart does. The restart then reports the new Worker as started, or as still starting. A start can also wait for a free start slot. The restart then says that the Worker has not started yet.

If new launch settings fail after the old Worker ends, restart clears its old link and marks the attempt errored when the database permits cleanup. The settings error remains visible. The Ticket stays stopped until an explicit restart, so old launch settings cannot start another Worker automatically.

If cleanup cannot establish that the old Worker ended, restart retains the conversation link and launch settings and marks the attempt errored. The cleanup reason stays visible. A failed restart reopens message admission, while unresolved cleanup still blocks a replacement Worker. Use Recheck Worker cleanup before another restart. A Paired Stage refuses a restart unless there is failed decision feedback and the user explicitly confirms retrying it. That confirmed restart stops the conversation and retries the feedback. A Ticket on another machine refuses while that machine is away, because the kill cannot reach it.

## Backlog and delete

Backlog pauses the next automatic Worker step. The stage, any parked proposal, the conversation, and the artifacts stay. Approvals still work, and a turn already running keeps running. The owner, Chief and current Manager can still reach a backlogged Ticket. A message from anyone else is refused with its reason, and a sender whose message was already accepted hears that it did not arrive. Resume clears the pause and restores eligibility under the ordinary checks. A Manager's counts by need put deferred children in their own backlog count. Their direct records retain the proposal and conversation facts.

Tickets come from the owner, Chief, or Managers. If a Manager omits the assignment, the Ticket goes to that Manager. If the owner or Chief omits it, the Ticket goes to the Chief. Tickets cannot be created on a timer. Daily schedules for measure sources remain separate.

Delete removes the Ticket's record and leaves its files. It is available from the command line and the API, not the browser, to anyone who stands above the Ticket. It refuses while the Worker is still busy, unless the caller forces it. A forced delete stops the Worker first. Transfer or delete any sources the Ticket owns before deleting it.

## Where the Worker runs

The destination defaults to the home. At creation, move, and launch, the machine’s latest report must list the selected provider. A new machine must connect first. Panels checks the model separately. If a machine that reported support is away, the Ticket waits for that machine.

The owner, Chief or current Manager can move a Ticket to another registered machine. The source must prove that the old agent stopped and that repository work is clean, with every commit already on origin. An untouched Ticket can move even when its branch does not exist on origin. A fresh conversation starts from the same Ticket record, branch, and exact source revision. The stage, proposal, ceiling, assignment and backlog state stay. Private agent memory does not transfer. Settings → Machines edits its name, icon, and color. These display edits never move work. The browser and iPhone show the stored machine name on work and conversation surfaces. A rename follows the shared machines read. Older or unmatched records retain their locale label. The Chief and Managers record their own machine. See [Managers](managers.md).

The browser accepts a move before it completes. Panels stores its progress, so the owner can leave and return. The move dialog shows five phases for one piece of work, or one row per item for Move everything, with a clock in tenths of a second. It draws each time from the phases the server recorded, and it ends in a finish mark. A refusal or startup failure shows its reason and a next step. A finished move shows once, then the dialog opens idle again. The page button shows the move while the dialog is closed. A server interruption ends the progress with an explicit failure rather than replaying a partial move. The command line keeps its final-result response.

Creation takes only `machine_id`. Each Ticket also stores a `locale`, derived from its machine: `vps` for the home and `external` for any other machine. Ticket detail and navigation report the stored locale. The owner registers extra destinations in Settings → Machines. See [Extra machines](executor.md).

## Where it shows up

Outside web links in editable text open in a new browser tab, or the default browser in the desktop app. Artifact links open in the viewer.

The Ticket page shows blockers, steps, artifacts and the conversation. The current step opens first. Each step opens independently and shows its text and any applicable controls.

The Artifacts row starts closed on each visit. Its count includes files in folders. A site with an index counts as one file. Open the row to see the files. Select a file to preview it in place. A second preview replaces the first.

The Workspace rail and each Manager page list Tickets by the attention they need. Creation happens from the command line, the API, or by asking Chief or a Manager. Tickets cannot be created on a timer. Daily schedules for measure sources remain separate. The browser has no new-Ticket form. A new Ticket starts from a preset or custom stages, and its stages belong to that Ticket.

## Decisions that shape it

- **The ceiling is the product choice.** A person decides, Ticket by Ticket and gate by gate, how much the Worker may do alone.
- **One door changes a Ticket.** `apply()` is the only way in, and the resolver behind it moves the Ticket through its saved stages. A preset amendment never moves an existing Ticket.
- **Status is derived, not stored.** The open attempt, a parked proposal, and live blockers are enough to say what a Ticket is doing.
- **Holding a review is not authority.** The holder says who must look. It grants no private approval route, and a Worker, which stands above nothing, can never decide its own proposal.

## Code

- `server/tickets/core/apply.ts`: the door. `server/tickets/core/decide.ts`: the decide command.
- `server/tickets/data/`: the writers behind the door, and the Ticket reads.
- `server/tickets/logic/rules/`: the rules module. `stages.ts` holds the stage order, `review.ts` holds the ceiling and who reviews, `decisions.ts` holds the resolver, `blockers.ts` the blocker rules, `proposal_checks.ts` the sync checks, `workflow.ts` what makes a workflow valid, and `turns.ts` the turn rules.
- `web/src/routes/TicketRoute.svelte` and `web/src/components/WorkerProposalCard.svelte`: the Ticket page and its gate.

A Ticket can name a remote starting branch for a new checkout. That branch is the default pull request target unless the Ticket explicitly names another target. Existing checkouts do not switch when the choice changes.

_Last verified: 2026-12-17._
