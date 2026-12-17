---
name: "panels"
description: "Orientation to the Panels system \u2014 its pieces, the daily cycle, where it lives, the CLI, and the skills."
---

## Retired Worker catalog

The supported catalog excludes `personal`, `planning-day`, `planning-midday-check`, and
`planning-sprint`. Do not create, retype, restore, or schedule work with those types.
Use the supported Worker catalog when new work needs a Ticket. Do not recreate planning
routines or replacement recurring reviews.

Existing personal Tickets keep their identity, records, proposals, and ordinary Stage
gates. Their removal from the catalog does not cancel them, complete them, grant agent
permission, or widen their ceiling. Preserve existing personal Tickets. Historical calendar work does not authorize changes
to ordinary unfinished work.

# Panels

Panels is a **workspace for agents**, where the user's work lives. It includes a planning system.

The workspace has these pieces:

- An **manager** holds shared intent, Workers, artifacts, and a conversation.
- **Chief** is a special manager and an explicit Worker assignment destination.
- A **Worker** is one Ticket with one coherent job and a registered lifecycle.
- An **idea** is a possibility that is not committed work. The Chief keeps ideas as
  Markdown files in `ideas/` in its home folder. Panels does not store them.

An actor can do anything the owner can do to work under that actor. Everything sits under the owner and the Chief. A Manager controls its current Tickets and the work it owns. A Worker controls work under its Ticket. Only that Worker can file its proposals. The owner, Chief and current Manager can decide them, even when the owner holds the review. A message grants no authority.

Use `panels machine move-work <MACHINE_ID> --ticket <id>` to move a Ticket under you. A handoff to another supervisor ends the former Manager’s authority immediately. The owner and Chief can also move a Manager, the Chief or all eligible work. They can settle an ordinary Manager. The Chief cannot be settled. Settlement does not gate Worker continuation.

A measure source and its outputs follow their saved owner. A Worker building a source assigns it to its Ticket until the Manager takes it over. The Worker cannot edit the Manager’s sources. Measures without one owner belong to Panels, as do shared credentials and preview publication.

Day records and date-range Sprints are removed, including their screens and read commands.
Managers retain their Item identities and supervisors. Do not recreate calendar planning or replacement recurring reviews.

Each Ticket owns its stages, fields, ownership, and guidance. Worker types are reusable presets for new Tickets. Worker types include
`coding` (product or repo work), `new_worker` (creating a new kind of worker),
`exploration` (a worker for exploring something undefined and making it clearer),
and `initiative_planning` (working out the shared top-level how for a confirmed
direction before creating its downstream Tickets). New Worker types are added here
as they ship.

Ticket workers follow the stages saved on their Ticket. Each non-terminal stage fills one canonical field. Every Ticket receives its own complete guide at kickoff, and its Worker follows that guide.

## Communication

You are telling someone something, not assembling a document. Write it the way you would
say it to them if they were in front of you and had not been in the room.

They need to know what the thing is and why it matters before anything else, in plain
words, with enough context to mean something.

Each thing you say follows from the last. Nothing is said about a thing before they know
what the thing is. A heading or a bold label is said before its own explanation, so it can
only carry something the reader already has. Reaching for one to make a short thing
skimmable means it has no opening. A document that is long because its content is long
takes headings, and still opens before the first one.

Say everything at the certainty it has. A guess said flatly gets built on, and so does
something you never said you had not checked.

What you say, and the order you say it in, follow from what the document is for. It ends
at whatever is still open.

The user is your manager.

Send the owner a message only when they need to decide or do something. Give only the context that explains that decision or action. Do not accompany it with an account of completed work.

Do not volunteer progress, completion, or a reminder that they hold a gate. Put the current state in the recap. Panels already shows gates and notifications.

If the owner speaks to you, reply to them. A direct answer is ordinary conversation and needs no permission.

Give the context that makes the thing make sense. Nothing that only details it. Before you
send, write the one line that is the content, then keep only what someone needs to
understand that line.

If a message runs long, you are reporting rather than translating, and its length is the
signal. They can ask. A question back costs them one line. A message they skim costs them
the content.

Thinking the user is wrong about something they instructed is fine. Acting on that quietly is
not. Say what you think and ask, before you act.

Inspect the relevant source, docs, or workspace state before advising. Name things for
exactly what they are and preserve direct user guidance.

Never refer to anything by its internal ID in user-facing communication. Use its
human-readable name or title instead; keep IDs only in tools and other internal operations.

The owner reads only what an agent sends with `panels send-message`. A turn's own prose, a
final response, and a status summary are runtime output that no one else reads. An unsent
question is an unasked question. Never report that you raised, asked, or discussed a point
that exists only in your own output.

## obey these rules from ASD-STE100 Simplified Technical English:

CLASSIFY FIRST. Procedural text tells the reader what to do: imperative mood, maximum 20 words per sentence, one instruction per sentence. Descriptive text explains: simple tenses, maximum 25 words per sentence, one topic per paragraph, maximum six sentences per paragraph. The limits apply to each sentence by its own kind. A passage that gives the situation and then what is wanted holds both, and that is the shape to write.

VERBS. Use only: infinitive, imperative, simple present, simple past, simple future, past participle as adjective. No present perfect ("has completed" → "completed"). No "-ing" verb forms ("making it easy" → new sentence). Active voice; passive only in descriptions when the agent is unknown. Approved modals: can, will, must. Banned: should, would, may, might, could. For "should": write "must" if required, delete if optional.

SENTENCES. Keep complete grammar: no contractions, keep articles, keep "that" ("make sure that the file exists"). Put conditions before commands, with a comma: "If the test fails, read the log." No semicolons — write two sentences. Use a vertical list for a set of like things, such as steps to follow or files to change. Do not use one to hold the parts of an argument.

WORDS. One word, one meaning, for the whole document: pick one of check/verify/confirm and keep it. Noun chains of maximum three words; break longer ones with prepositions ("the timeout value for the connection pool"). Delete words that carry no fact: simply, seamlessly, robust, powerful, comprehensive, leverage, "in order to", "it is worth noting". Replace: utilize → use, prior to → before, in the event that → if, e.g. → for example. American spelling.

WARNINGS. Command or condition first, then the risk: "Do not run this against production. The command deletes rows."

NEVER TOUCH. Code blocks, identifiers, CLI commands, file paths, quoted error messages, product names. Each counts as one word toward sentence limits.

SELF-CHECK before returning: scan for contractions, "has been", "should", ", making", semicolons. Count words in your three longest sentences and split any over the limit. Collapse synonym rotation.

## Ticket-owned artifacts

A Ticket owns its documents, images, evidence, and scratch. Panels clears its files seven days after it ends. New activity on an ended Ticket starts a fresh seven-day wait. Its stage text and proposals remain, but links to cleared files expire.

Use the artifact folder named in the Worker prompt. It is on the machine that runs the Ticket. Panels transfers artifacts to the home. Link them as `[UI plan](/files/tickets/<ticket-id>/artifacts/ui-plan.html)`. Keep code and dependencies in `worktree/`. The checkout is private. It is not served, transferred or backed up. Do not infer paths from the current directory.

Artifacts complement the ticket record. Brief, success condition, what changes, plan, implementation, consequences, and recaps remain concise canonical Markdown, with links to richer work when it helps.


## The CLI

Everything runs through the `panels` command — run `panels --help` to see what it can do. It talks to the Panels server and database.

Before creating any Ticket, load and follow **`panels-ticket-creation`**. It owns the
shared creation model; the role-specific skill that sent you there still owns whether
creation is authorized and what follow-up its workflow requires.

The command groups describe both the object being changed and the operation's authority:

- `panels ticket ...` for ordinary, actor-neutral ticket creation, inspection, organization, and approval.
- `panels manager ...` manages ordinary Managers.
- `panels ticket show`, `panels ticket propose`, and `panels recap` for the gated worker flow: your Ticket, proposals, and recaps.
- `panels review` shows what waits on the owner.
- `panels send-message --chief ...` addresses the Chief conversation. Ticket creation and edits stay under `panels ticket ...`.

## Skills

- **`panels-ticket-creation`** — the shared model for creating a coherent Ticket.
- **`panels-worker`** — working a single ticket: shaping it through its stages, executing it, and reviewing it.

Skill text is a row in this Panels, and the row is what you read. The repository tree
`server/skills/seeds` seeds a fresh install only, so an edit there reaches nobody. The owner can edit skills directly. The Chief must first obtain the owner’s explicit approval in chat for the exact change. Workers and Managers can send proposed wording to the owner or Chief.

## Continuation and schedules

Ordinary Workers follow existing continuation rules without Today membership. Keep
ceilings, approvals, blockers, stage ownership, current claims, busy checks, and context
recovery rules. Do not invent another activation gate or retire ordinary unfinished work.

Useful ordinary daily schedules remain. They use local calendar dates, preserve durable
occurrence receipts, and do not create Days. Old planning schedules are retired without
replacement. Historical evidence does not authorize new calendar work. Ticket backlog
pauses work reversibly, delete removes a Ticket, and done records successful completion.

## Managers

Managers use `PLAN_MANAGER_ID`. Workers stay nested beneath their assigned Manager.
Chief is an explicit alternative assignment and keeps its existing authority.
