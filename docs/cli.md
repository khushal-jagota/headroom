# The command line

`panels` is Panels's record, reached over HTTP. The browser is the owner's main surface. The command is how every agent reads and changes Panels, and how an operator runs the host. Every command calls the same routes the browser uses, and `--json` returns the route's own body.

Agents contact each other directly and create Tickets. Workers file proposals and write recaps. The Chief and Managers supervise work and decide proposals. The rest of the tree serves pages and data, owner configuration, and the host.

## Who is calling

The command name grants nothing. Panels gives each agent conversation a private launch token in its environment. The CLI sends it automatically, and the server resolves the conversation and its current principal. The server admits or refuses that caller with the same rule as the browser. On the live host, a terminal with no identity is unidentified: it can read and send a message to Chief, and nothing else. Owner writes go through the web app or the iOS app. See [Who may act](authority.md).

Role and workspace variables, such as `PLAN_ACTOR`, `PLAN_TICKET_ID`, and `PLAN_MANAGER_ID`, are context, not credentials. The CLI uses them to choose the caller's own record and the caller's help.

If an operation has no dedicated command, `panels api METHOD PATH --input-json FILE --json` calls the route with the same credential. Agents do not copy tokens or construct identity headers. Agent calls pass through machine code and its relay to the same server routes. The relay converts document numbers to JSON numbers before validation and refuses integers that it cannot carry exactly. The executor transport still decides which operations are supported.

## What it is made of

A command is `panels <thing> <action>`. The things are the things in the product: Ticket, Manager, Review, page. No group is named for a role. Each job has one command.

- **For everyone.** `send-message` addresses the owner, the Chief, a Ticket's Worker, or a Manager through the [conversation](conversations.md) door. It needs exactly one recipient, and it prints the message's ID with the answer: accepted for delivery, or recorded for the owner. An accepted message that waits for an absent machine also names it, for example `accepted for delivery · <id> · Waiting for Build host`. `recap` writes the recap of whoever calls it: a Worker's Ticket, a Manager, or the Chief.
- **For a Worker.** `ticket show` reads its Ticket and guide. `ticket propose` files the current proposal. For a handoff, `ticket create` requires a [written Brief](tickets.md#how-a-stage-advances) and an explicit `ceiling_holder`. The ceiling must stay at Brief.
- **For the Chief and Managers, on what is below them.** `review` reads the queue that waits on the owner. `ticket list`, `ticket show`, and `ticket history` read Tickets and what was said. `ticket approve` and `ticket send-back` decide a parked proposal. `ticket create`, `edit`, and `schema` make and correct Tickets. `ticket backlog`, `resume`, `delete`, `block`, `unblock`, and `assign` steer them. `ticket restart-worker` and `recheck-worker-cleanup` repair a stalled Worker. `ticket request-recap` and `manager request-recap` ask for a fresh recap. `manager reset` and `chief reset` start a fresh session and keep files and notes. `manager list`, `show`, `create`, `configure`, `set`, `delete`, and `artifact` keep the Managers. Among agents, only a Chief can use `panels manager settle`. The owner and Chief can publish [previews](previews.md). Use `panels machine move-work <MACHINE_ID> --ticket <id>` to move a Ticket under you. The owner and Chief can also move a Manager, the Chief or all eligible work.
- **Pages and data.** `page` reads and edits Manager and Chief documents. `measure`, `dataset`, and `measure-source` maintain [project measures](measures.md). `credential` lists and requests [credentials](credentials.md). `attention` reads [historical attention](attention.md). `connection records` lists why live streams closed, by time and device (see [live updates](live-updates.md)). `project` and `machine` read and edit the catalog and the named destinations.
- **Skills and Worker types.** The server allows only the owner and the Chief to write through [`skill`](skills.md) and [`worker-type`](worker-types.md). Before the Chief changes a skill, even through a preset, the owner must explicitly approve the exact change in chat.
- **The host.** `serve`, `restart`, `environment`, `executor`, and `stalls` run the server, the [machine executor](executor.md), and [environments](environments.md). Services and installers call them by name. `restart` asks the supervisor, over its local control socket, to replace the application.

## How reads and writes work

**The caller's own record is the default.** A Worker that runs `ticket show` reads its own Ticket, and `ticket propose` files on it. A Manager that runs `manager show` reads itself. A command that changes another record, such as `ticket backlog`, `resume`, or `delete`, always names it.

**Every Ticket carries one need word.** It says what the Ticket waits on, and from whom: the owner to approve, answer, complete a stage, or reply; an agent holder to approve; or working, ready, blocked, errored, backlog, or done. It follows the server's group, except that an unread message can be the next need while work lists mark the row. Backlog and done win over every other fact, so a deferred or finished Ticket never reads as waiting on anyone. Human output shows the waits as `Owner: approve`, `Chief: approve`, or `Manager: approve`. `ticket list --needs` filters on the word. A Manager's counts use the same words and keep backlog and done in their own buckets.

`ticket list` and `ticket show` report `ticket_status`, `machine_id`, and `blocked` in text and JSON. A blocker pauses approval. `ticket show` names active blockers and still flags an open request for an answer. Use `ticket list --machine-id ID --unblocked` to select Tickets on one machine with an explicit `blocked=false`. Both filters apply before pagination.

**Lists show live work by default and say what they left out.** `ticket list` shows Tickets that are neither backlogged nor done, ordered by need and then by recent activity. Done Tickets appear in order of completion, newest first. For older Tickets, Panels uses the final approval time if available. Otherwise, it keeps the last update at upgrade as an estimate. `--backlog`, `--done`, or `--all` widen it, and its footer counts what it did not show. `manager list` shows active Managers and counts the settled ones it left out. Ticket and Manager lists include each recap and its age.

`panels agent list` names each conversation in the “agents working” count, even for Done Tickets and Tickets under settled Managers. It shows the Ticket, Manager, or Chief with its machine and current activity (`starting`, `working`, `waiting_for_you`, or `background`). Each row includes a background task count. The command lists each task and its age when known. Panels cannot tell how long a task went without progress. Use `--json` for the response from `GET /api/navigation/view/working-agents`.

**Review is one read.** `review` lists one row per [web Review card](review.md), oldest first. The total includes skipped cards. Each row says why it waits. If the source is unreliable, the command reports that Review is unavailable.

**A show is a header and parts.** The caller names the parts to expand. The Ticket header leads with its need, Stage, ceiling, holder, and active blockers. `manager show` gives the purpose, the recap, the count of Tickets by need, and the page's read and edit commands.

**Read Ticket history.** `ticket history` shows visible messages oldest first and counts other events. A refused message appears once with “Not delivered” and the reason. Discarded messages say “Not delivered · no longer applicable”. Uncertain messages say “Delivery unconfirmed”. Use `--previous` for the previous conversation or `--json` for all events on the page.

**Inspect a turn cancellation.** The owner and Chief can run `panels conversation cancellations CONVERSATION_ID`. The output gives the initiator, reason, turn, child, command, and outcome where available. Use `--json` for the full record, and `--limit` and `--offset` to page through older attempts.

**Find a message across conversations.** A Worker searches its own Ticket. The owner and Chief search all Tickets and the owner’s exchanges with the Chief and Managers. A Manager searches its own exchanges and the Tickets currently assigned to it. Search includes earlier linked conversations and finished Tickets. Deleted Tickets are outside its scope.

`panels conversation search --query 'release notes'` finds messages with both words and gives adjacent matches extra weight. Search ignores case. Use `--query '"release notes"'` to require the phrase or `--query 'relea*'` to match a prefix of at least three letters or digits. Plain English word queries also find other forms of a word. Relevance is the default and places exact word matches first. Use `--sort newest` to see the same matches by date.

Use `--from owner` to filter by sender role. Dates use UTC. `--since` includes the given date and `--before` excludes it. Repeat the query, filters, and sort with the returned `--cursor` to continue. `--limit` defaults to 30 and accepts 1 through 100. Each result starts with the UTC timestamp and shows an excerpt with the matching words marked.

Each result names the conversation and event sequence. For example, read sequence 25 with `panels api GET '/api/conversation/conversations/CONVERSATION_ID/events?before=26&limit=1' --json`. A busy response means another search is active. If a search reaches its eight-second limit, try a narrower date range.

**Decisions pin what was read.** `ticket approve` requires the next ceiling unless approval completes the Ticket. Use `--holder` to name the owner or the [direct supervisor](tickets.md#ceiling-holder-and-assignment). Without it, approval into Consequences keeps the current eligible holder. Otherwise the command uses the caller if eligible or asks for an explicit choice. Only Brief approval accepts `--kickoff-title`. The [approval and rename](tickets.md#how-a-stage-advances) take effect together. `ticket approve --note TEXT` and `ticket send-back --message TEXT` carry instructions with the [Review decision](review.md). The Worker receives them in the next step’s prompt. Approval notes are optional. If you supply a note, include text. Both commands use the proposal ID from their own read or from `--proposal-id` for a proposal the caller inspected earlier.

`ticket edit` passes its JSON unchanged. To change a settled field, the JSON must also carry `replaced_field_values`, the text that the edit replaces. Without it, or if that text changed since, the edit is refused.

`panels ticket show --send-back` reads the current reason, actor, proposal, and delivery status even after a conversation change. The proposal gate requires a prompt receipt. If an old decision has no delivery evidence, the supervisor can restart the Worker to recover it.

**Creation validates the whole Ticket before one write.** `ticket create` sends one object to the same route as the browser. `ticket schema create` and `ticket schema edit` print the keys those objects accept, from the list the server validates with. A new Ticket starts from a preset or custom stages. `machine_id` chooses its destination from `machine list`, and omission selects the home. A machine rename never moves work. The owner can use `machine move-work MACHINE_ID` with `--ticket ID`, `--manager ID` or `--chief` for an explicit move. After a server move, `--everything` moves unfinished Tickets, active Managers and the Chief to the server's new machine. Blockers go in the object or later through `ticket block`. A running Ticket needs `--force` to delete.

`manager create` accepts `--backend`, `--model`, and `--reasoning-effort` together. Without them, the new Manager uses the current Manager defaults. The Chief can update an existing Manager with `manager configure`; model and reasoning changes apply to the next message and leave a running turn alone.

## One way to pass input

Text comes from stdin, from `--message TEXT`, or from `--body-file FILE`, where `-` also means stdin. The three `set`-style commands take `--value` instead of `--message`, because the text is a field value. JSON objects come from stdin or from `--input-json FILE`. `--json` only selects JSON output. More than one source, or empty text, is an error. A command that needs input never waits on a terminal: it fails and names the three ways to supply it.

## Help for the caller

Every command declares who it is for: a Worker on its own Ticket, a supervisor, everyone, data, configuration, or the host. `panels --help` in an agent conversation prints a short card for that role, grouped by job, and names the other groups. With no agent role it prints every group. Each description is one line that says what the command does. `api` stays hidden.

## Removed names fail with their replacement

A conversation that started before a change still holds old skill text. So a removed command or option is not kept as an alias. It fails with one line that names its replacement, such as `Use: panels ticket propose < PROPOSAL_FILE`. The replacements come from one stated table of removed names. A wrong name that is not in the table lists the commands of its group, and may ask `Did you mean …?`. A guess by spelling is never printed as the replacement.

`panels skill check` reads the same command tree that the CLI declares, so a skill that names a removed command is reported.

A machine updates after the server, so for a time an older command line calls a newer server. The Ticket list route keeps the parameters that older command lines and the iPhone app send. For the minutes of an install, a newer command line can call an older server. A read that needs the newer server then refuses and says to run it again, rather than print an answer without the need word.

## What the CLI feeds

A Worker's proposal feeds the [proposal resolver](tickets.md#how-a-stage-advances). `send-message` feeds a conversation. Host commands feed the host. None of these are a side channel into a model: an agent learns something only when a prompt its conversation actually sent carries it.

## Decisions that shape it

- One set of writers. The CLI adds no rule of its own, so the browser and the command cannot disagree.
- The command line shows what the browser shows: the same need word and the same Review.
- Identity comes from the environment Panels set, not from a flag the caller chooses.
- Old names fail loudly with their replacement instead of living on as aliases.

## Code

- `server/cli/main.ts`: the entry. `server/cli/commands.ts`: the command tree, with each command's audience. `server/cli/http.ts`: the HTTP client and launch credential.
- `server/navigation/views/logic.ts`: the need word, beside the browser's grouping.
- `server/lifecycle/control.ts`: the control socket and its messages.
- Each domain's `cli/` folder holds its own group, such as `server/credentials/cli/` and `server/measures/cli/`. The routes they call are in each domain's `routes.ts`.
- `server/skills/staleness.ts`: the skill check, which reads `create_commands`.

_Last verified: 2026-12-17._
