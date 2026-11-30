# Conversations

A conversation is one agent, working in one folder, with a permanent record of what was actually delivered to it and what it did. Every Ticket Worker, the Chief, and every Manager has one, and each stores its own conversation id. A person typing, an automatic Worker step, a Manager wake, and a recovery notice after a deploy all enter that same conversation. There is no second input path: an edited Ticket field or a parked proposal reaches an agent only when a later prompt carries it.

## What a conversation is made of

- **The notebook.** The append-only record of finished facts: a delivered prompt, an agent's finished reply, a tool call, a permission ask and its answer, a model change, a turn ending, a message to the owner, a refusal, a discard, and a backend's own reply to a slash command such as `/goal`. A row is written once. Private reasoning is dropped. A finished reply shows in the full conversation only. It is not addressed to anyone, so it raises no unread mark or notification.
- **The live tail.** The text of a running turn, streamed straight to an open pane. When that text finishes, the notebook records it as a reply and the tail clears.
- **The conversation system.** One core that holds messages while the agent is busy, starts and stops the child process, writes the notebook, and decides each send's fate.
- **Three backend adapters.** Codex through its app server, Claude through the Claude Agent SDK, and Antigravity, Google's `agy` CLI, over the Agent Client Protocol (ACP) through a shared ACP layer. Claude processes report the entrypoint `panels`, not the SDK's `sdk-ts`, because Anthropic charges the 5-hour limit more for SDK traffic. The backends are a closed set, and one door turns an untrusted name into a member of it or refuses it.
- **Send Message.** The door a person, the Chief, a Manager, or a Worker uses to address someone. It finds the recipient's current conversation and records who sent the message. A message to an agent opens with a header that names its sender. A Worker's header gives its Ticket title, its Ticket, and its Manager or Chief. A Manager's header gives its title and ID. The recipient can reply to the ID. A message to the owner keeps the short label. An agent message to the owner commits locally with its receipt, even while native work blocks that agent's conversation. The notebook keeps its normal sequence, unread state, and notifications. Messages to agents retain their delivery-dependent receipts until the durable recipient delivery path is active.
- **The pane.** The same conversation dock on a Ticket, the Chief, and a Manager (a [goal](goals.md) shows its holder's), with a composer for text, attachments, and voice. Voice is transcribed into the draft, so audio never enters the conversation. The dock opens into the full conversation, and on a phone typing always happens there: the open conversation fills the screen above the keyboard. The screen keeps the last eight conversations it read, separately for Focus and Full. Opening one again, from the dock, another page, or the other lens, draws it at once, and the live tail then reads only what came after it. A tab that comes back from the background reads afresh, because its socket reconnects first. A conversation that is not kept shows a conversation-shaped skeleton until it is placed. Full opens with every turn's messages and runs of tool calls in its first page, each run closed under one line that says what it did. A run's calls load when it is opened. Every open, from the dock or a link, lands at the newest line, and the conversation is shown only once what is in view has finished drawing, so nothing moves after it appears. One owner places the thread: it holds a target (the newest line, a sent message at the top, or a saved line) and puts the thread there on every layout change, and a reader who scrolls away is left where they are. A thread that was never shown, like the Chief's dock when the page loads, is placed before anything moves it, so a send from the dock first shows the newest line and then raises the sent message once. A sent message taller than the thread has no room under it for the answer. It settles once with its top at the top, and stays there until the agent's answer or another row shows under it. Then the thread moves to the newest line. Coming back to the tab keeps a place the reader scrolled up to. A reader at the newest line comes back to the newest line. The dock stands on the page's bottom edge, and no box between it and the window can scroll, so a long paste grows the composer upward and never lifts it off the floor. The dock keeps its menus within the visible screen. Hover previews show the same model label as the composer and the current activity. While a turn runs, previews and the status above the composer show the same live elapsed time as the open conversation.
- **Files in a message.** HTML pages run on the Panels origin in the web and iPhone apps. They can use the owner’s Panels access. Managed file boundaries still protect private files and worktrees. A named HTML or Markdown file is a link in its sentence that opens the full preview. A picture or video keeps its own shape, several side by side form a grid, and a press opens one at a time in a dark full-screen view that Esc closes. Each one takes its final box before it loads, then fades in, so nothing around it moves. The browser reads a sent picture's or video's width and height from the file, and the message records them. A sent message shows the browser's own copy at once, with the upload's progress on it. Media with no recorded size, such as a Ticket file in an agent's reply, gets one fixed frame. Audio keeps its inline player. A web link in a message opens in a new tab, or in the default browser from the desktop app, so Panels keeps its place.

Every chat uses one column for its transcript. Spinners, status dots, tool glyphs, and list markers stay inside that column, before their words.

```
 person or agent             Worker step · Manager wake · recovery
 (Send Message)                          │
        └──────────────┬─────────────────┘
                       ▼
             conversation system ── notebook ──► attention, Review, notifications
               │            │
               │            └─ live tail ──────► open pane
               ▼
   adapter (Codex · Claude · Antigravity)
               │
               ▼
   child process on its machine, through that machine's code
```
The backend's own session id is internal and can be rebound without anything outside the system noticing.

Each backend is a driver package under `server/drivers/`. Its manifest declares names, icons, model rules, provider homes, and required tools. The server uses those facts without a native factory. Each machine builds the live registry and owns its provider probes, sign-in, allowance, and model catalog. An unavailable machine or provider never falls back to server execution. The web and iPhone apps read driver labels and icons through `GET /api/drivers`.

Hermes is not a backend now. A saved Hermes conversation still opens with its whole record, under its name and initials, and a message to it, or any launch whose saved settings name Hermes, is refused by name and starts nothing; a Ticket saved on Hermes waits and says why until it is restarted on another backend.

Every adapter keeps the same event rules, written in the backend contract. Each event inside a turn names its turn. A prompt or the agent itself can start a turn, and each turn has one ending. Streamed text and tool progress go to the live tail and are never stored. A turn ending says whether the child can take another prompt. An ask is answered only through the child that raised it. A tool call names one of the standard ACP tool kinds and keeps the tool's own name as its title. A replay suite runs the Codex and Claude adapters against recorded wire traffic and checks these rules.

Antigravity reports an explicit async command as background work when that command remains active after its prompt ends. Its later tool result ends the background task, and agy resumes itself without a Panels prompt. Its ACP stream does not expose a reliable subagent lifecycle, so Panels does not report subagents as background tasks. Unsolicited agent activity and permission requests enter an agent-started turn. ACP supplies no successful ending for that turn, so it remains active until cancellation, stream failure, or the existing silence limit.

Machine code gives each agent a capability for its exact child and conversation. Every agent request crosses the authenticated machine relay. Before delivering a message with attachments, machine code downloads the files and verifies the server's identity. Reset revokes the old conversation's authority and preserves its notebook. Generic conversation starts cannot choose a privileged identity.

Claude and Codex run from owner-maintained CLI installations outside the app. Settings → Backends shows their installed and latest versions on the selected machine. Only the owner can update them there. Antigravity runs the host's own `agy`, version 1.5.1 or later, with its normal CLI login under `~/.gemini`; Panels never updates it. Updates change the selected user-local installation, and new agent processes use that version. A failed lookup of newer releases does not stop ordinary conversations. Before each backend starts, it checks its selected CLI. Each version verdict is remembered for the exact installed file, so a start reads the version again only after the CLI changes. It also checks the version the running CLI reports when it connects. If that CLI lacks a required feature, the backend names the required update, and a turn is refused before any launch is recorded. The adapter reads only the protocol fields it needs and ignores unrelated additions. The feature minimums and their reasons live in each driver's manifest and in `server/conversation/backends/cli_compatibility.ts`. CLI updates stay on the selected machine.

## One composer

The web has one composer, `Composer.svelte`. The conversation, a Review reply, the Chief box on Review, a proposal note and an ask's own answer all use it, so it looks and behaves the same on every page. It is one line at rest and grows to two rows when the words wrap or an attachment arrives. Attachments wait above the words. Enter sends, and Shift+Enter adds a line. A place adds parts but never another look: the conversation adds its model picker, delivery mode, commands and asks. A proposal note has no send, and Enter there flashes Approve and Send it back. The composer carries its own design tokens, so it does not depend on the page around it. The desktop app shows the same web composer. The iPhone has its own single composer view.

## Attachments in composers

Every web composer accepts files through one picker, file paste, and a drop onto the whole composer. Conversation, Review, approval, and artifact views share one file-size policy. File type does not determine which composer accepts it. Images, videos, and other files use the same streamed upload service.

Claude and Codex free-text question answers can carry attachments. The files reach the agent's machine before the answer supplies their readable references. They belong to that answer and do not become a separate queued message. Questions that accept only listed choices retain that restriction and explain it beside the answer controls. Antigravity's current integration has no structured-question channel; its ordinary messages accept attachments.

## How a send works

A send that names its message answers at acceptance: once home saves the complete input and its delivery obligation. Agent messages, the owner's composers, and a terminal send that names its message all work this way. The recipient owns delivery after that commit, so a slow launch or a stalled file download holds no sender, and the next send to the same recipient does not wait behind it. Acceptance does not claim that the backend received the prompt. A message to the owner needs only its local event and receipt.

An absent machine does not refuse a send. A message to a conversation whose machine never joined, is away, is restarting, or runs code this home refuses is accepted the same way. It waits in the queue in order, whatever its mode. A recipient without a conversation gets one at once, and its agent starts when the machine returns. The conversation read names the wait, for example "Waiting for Build host", and the composer's queue and the CLI answer show it. When the machine leases again, its waiting messages drain in order. A machine that can never join again refuses instead: one with no machine credential, other than the home machine and the original Mac before its legacy access closed. A replaced credential still waits, because its join is pending.

Recipient admission gives all producers one order and releases its locks before native preparation or delivery. A persistent generation fences restart, reset, cleanup, deletion, and move. Intake refuses promptly while such an operation remains unfinished. Waiting prompts survive a server restart. Recovery resumes unattempted work and reconciles native attempts from their command records. Without proof of an outcome, delivery stays uncertain and does not repeat automatically.

Failed or interrupted cleanup keeps its safety fence until an explicit retry proves cleanup. Messages to that recipient receive a terminal refusal, so the sender can continue with later writes. A new message after workspace retirement is accepted durably first, so its sender moves on at once. Cleanup of the old conversation then runs outside admission, and the held message becomes the first input of a fresh conversation. If the old conversation still runs a turn, the message receives a refusal and the turn continues. If cleanup fails or a server restart interrupts it, the held message receives one terminal refusal, and the safety fence remains until an explicit retry. Other messages to that recipient receive a refusal while cleanup runs. Pending custody limits apply per recipient, and a full recipient does not block admission for another recipient.

A busy agent is not a refusal. The sender picks how a busy agent meets the message:

- **Steer**, the default for messages from people and Panels system prompts, injects text into the running turn when the backend's driver says it can steer an active turn. Antigravity cannot, so a message sent during its turn waits for the turn to end.
- **Queue** holds the message until the agent is free.
- **Send now** ends the running turn and runs this message ahead of anything held.

Messages that cannot join a running turn, such as attachments or a model change, wait in the queue with a visible reason. A refused steer also waits there, and a held message promoted to steer keeps its place when the steer is refused. **Stop** ends the running turn.

A send is done at acceptance, in every mode. A composer shows its done mark and finishes when home answers that it accepted the message. It never waits for delivery, which can come much later when the agent is busy. A failure after acceptance does not return to the composer: the recipient's conversation draws the message as refused or uncertain, with Try again and Edit, from stored rows. The iPhone outbox shows done earlier, at its local save, because it works offline.

Every send returns a fate. An accepted message's ID also names its later outcome, which home reads from stored rows alone: pending, delivered, refused, discarded, or uncertain. A sender without an ID still waits for the delivery fate. The fate is about delivery, not about whether the model agreed or obeyed. A proven failure before a native send is a refusal. A failure after a possible native send retains uncertainty and never authorizes a replay. An owner message refused before acceptance stores its cause and the sentence that explains it: `recipient_unavailable` for a deleted recipient, `machine_unavailable` for a machine that can never join, `refused_before_acceptance` for a lifecycle fence or an invalid choice, `conversation_save_failed`, `home_restarted_before_acceptance`, or `recipient_conversation_replaced`.

| Fate | Meaning |
| --- | --- |
| accepted | Home holds the message and owns its delivery. Its outcome comes later. |
| started | The prompt reached a live backend. |
| queued | Headroom is holding it until the agent is free. |
| injected | A steer was admitted into the running turn. |
| refused | Delivery did not happen, and the reason says why. |
| uncertain | The prompt may have crossed the wire. Headroom does not retry it. |
| suppressed | Dropped on purpose before the wire, usually because a notice went stale. |
| recorded | A message to the owner was written. No backend was called. |

On the web, Send keeps the words in the box, greyed, and the box takes no keys until the send answers. A key pressed then cannot change or hold the send. Accepted, the box empties. Refused, the words come back with the reason under the box. Uncertain, the words come back and the message keeps its mark. Queue sends to a busy agent wait in a tray on the top edge of the composer, one line each, with **Steer**, **Send now**, **Edit**, and **Remove** on the line when available. A queued message enters the conversation when the agent takes it. Steer, Send now, and sends to an idle agent appear in the conversation at once with upload progress. Each says "Accepted for delivery" until its row says what became of it, and only a message in the queue shows its place. Panels follows each message's outcome by its ID, which also covers a lost response. **Try Again** after a connection failure repeats the original submission, including its destination. **Edit** restores a confirmed failed draft. If the agent did not confirm receipt, Panels shows that on the message and avoids another handoff. A server restart restores acknowledged queued replies and retains their delivery modes and order.

In the browser, one ledger per destination owns every message sent there, from the conversation, its composer, or Review. Each message has one fate that follows home's steps: waiting in the tab, sending, accepted, held in the queue, then delivered, refused or uncertain, with "no answer" for a request that never answered. Every input moves that fate in one place: the send's answer, a later read by message ID, the record's receipts and rows, the view's held and pending lists, and the three-minute wait. The ledger saves itself for the tab before a message goes, sends messages that wait for files or an earlier send in order, and a message leaves it once its row is drawn. The thread, the queue tray, the composer and Review only read it. Code: `web/src/lib/conversation/sentMessages/`.

What happens to a Worker step after each fate belongs to [Worker steps](worker-steps.md).

The phone keeps at most 300 transcript items and 512 KiB of inline and ordinary expanded bodies. One visible deferred expansion can exceed that budget, up to 2 MB. Another oversized expansion replaces it, and it leaves decoded memory when it leaves view. The reader preserves the visible neighborhood. Older ranges remain available through Earlier messages, and Latest returns to the newest window. The reader retains at most 20 server history scopes. A late older page survives reconnect only while its history window remains valid. A replacement snapshot invalidates the pending page and supplies the current Earlier messages cursor.

The collapsed phone dock requests status only. The full conversation acquires transcript demand and a fresh stream snapshot. The reader saves bounded display through the background cache writer. Saved rows start stale and supply neither stream coverage nor read credit. Only visible decoded remote rows from the current reader can mark messages read. Drafts and audio keep their separate owners.

## Charts in messages

Chief, Manager, and Worker messages use the same Markdown surface. Ordinary Markdown tables already work. A closed `panels-chart` fence draws an inline bar or line chart with the shared goal chart plots. Chat charts omit range controls and the headline number. Charts with multiple series show a compact legend in the plot colors. The message supplies snapshot numbers, without a saved goal or a live measurement binding.

For example, this message compares two repositories:

````markdown
```panels-chart
{"kind":"bar","title":"Merged PRs per week","series":[{"name":"Panels","points":[{"label":"Week 1","value":4},{"label":"Week 2","value":7}]},{"name":"Website","points":[{"label":"Week 1","value":2},{"label":"Week 2","value":3}]}]}
```
````

Use `"kind":"line"` for a line chart. The send-message help describes the supported options. Invalid, unsupported, or incomplete chart specs remain code, so a bad chart does not break its message. The Markdown sanitizer stays in place, and chart labels stay text. Editable Markdown retains the source fence.

Values accept fractions between -9007199254740991 and 9007199254740991, inclusive. Null marks missing data. The `format.decimals` option accepts integers from 0 to 20. Point labels must be unique within each series.

## Lifecycle

A conversation has at most one child process. Its machine code owns that process and its folders. The server records the assignment and uses machine reports for recovery. The server never launches agents. Only a temporary startup path checks and retires processes left by prior direct-launch releases. Unproven cleanup keeps the conversation fenced.

An executor agent can keep its process, turn, open asks and capability across a home restart. An idle child is stopped, and the next send resumes the stored session, or is refused if the backend cannot restore it. A local child whose process or wire ended during a turn says so at the turn's end; the core holds new messages, stops that child, and the next message starts a fresh one. A Codex child that died while idle is replaced by the next send. A refusal or failed turn caused by a backend keeps the backend's own error text, with secrets removed, in the notebook and in one log line.

A Claude start on a machine that times out during initialization can recover before the waiting message is delivered. The [executor](executor.md#commands-and-output) keeps the message in order and only replaces a child after proving cleanup. This does not retry a message that may have reached an agent.

An agent can start a background task, such as a long test run, that outlives its turn. Headroom records task starts and ends in history and names live tasks after the turn. A live task keeps the child active. Stop and the composer still follow the turn alone. If the child goes away first, Headroom asks the agent to read each lost task's output and restart it or report. A killed conversation drops its tasks without a prompt.

Each driver declares whether background completion wakes its agent. Claude wakes itself. Codex uses a completion notice from Headroom to resume and read background results. Its experimental native wake setting stays off. Its driver reports the turn and its reason, which appears where a prompt normally goes. Headroom records that turn's text, tools, usage, and ending. The status and spinner show that it works. Queue waits, Steer joins the turn, and Send now interrupts it. For a driver that needs a prompt, Headroom sends a short completion notice through the same route as lost-task notices.

Headroom can automatically compact a large, quiet conversation while its agent is still live and the backend's prompt cache is warm. It skips completed Tickets and conversations with no measured size. A message sent meanwhile goes straight in unless compaction is already under way. That compaction and a Worker's memory-loss note are upkeep, not work, so they never schedule another round. A Worker's conversation gets upkeep only while it is its Ticket's current one and the Ticket is not in the backlog.

Held messages live in memory, so a restart loses anything not yet delivered.

A save that fails for a passing reason, such as contention, retries until it succeeds. A save that cannot succeed gives up after a few tries. Its conversation then stops its agent, ends the turn as failed, and refuses new messages until a restart. A prompt the agent may have is recorded as uncertain, so nothing resends it. A corrupt database stops all new work. Both failures raise an alarm.

New conversation ends the running turn, discards held work, and links a fresh conversation. The old notebook stays as history, and only the active conversation accepts sends.

After a deploy or ordinary crash interrupts a session, an eligible conversation gets one inspection prompt through the ordinary send path. Headroom never replays uncertain actions. Recovery requires proof that the exact previous child stopped: machine code records its identity before dispatch and proves retirement from its local process evidence. If a machine is unavailable, recovery retries with a capped delay, and the next startup resumes whatever remains.

Unresolved cleanup blocks replacement and keeps the workspace occupied. Restart checks remote cleanup again and reopens message admission if it fails. Local and remote retirement are separate proofs. An unknown delivery remains unknown. The next ordinary send can resume eligible held messages.

Machine code saves exact supervision before native launch and keeps physical process evidence on that machine. A start without its required evidence is refused. For prior releases that launched directly, the server retains only the retirement path: it checks or ends the recorded old process and keeps replacement blocked until retirement is proven. It never starts a replacement itself.

Unresolved historical ownership keeps a conversation fenced. Missing cleanup evidence alone does not prove that a child stopped. Restart accepts a successful exact stop even without a start record. The temporary server retirement path can leave an old survivor for operator action. After every home completes a startup of this release, that path can leave the server too.

A restart of a machine's executor process interrupts its turns the same way: once the machine has sent everything it held for a conversation, that turn ends interrupted and gets the same one recovery prompt, which resumes the session in a fresh agent. A message the old process never fetched goes to the fresh agent instead, and nothing is interrupted. A steer the machine does not take in time, or that later proves it never reached its turn, waits in the queue as the next message.

## Worker processes

On Linux and Apple Silicon, backend processes and their descendants start with a file mask of 0022. Machine code retains its own mask for private state and credentials.

One subsystem supervises every agent process, whichever role it serves: Workers, the Chief, Managers, and generic and test conversations. Each machine's code runs it for the conversations of that machine. Supervision records exact ownership before the backend starts, bounds shutdown, and reconciles records after restart. A Worker's record belongs to its Ticket, so a new Worker stops that Ticket's previous one. Every other record belongs to its conversation, so a relaunch stops only that conversation's previous process, and a Chief or Manager can neither stop nor be stopped by a Worker's record. Machine code retains its supervision records through exact retirement. One shared observer checks local processes together. It saves new ownership evidence and drops processes that the cleanup check already counts as ended, so a long-running agent's record stays small. Concurrent stops share fresh checks without holding up other background work.

On Linux, each supervised process gets its own session and, on hosts with cgroup delegation, its own cgroup before the backend runs. Stop kills the group and requires proof that it is empty, and neither session changes nor parent exit escape it. Requests to preexisting external daemons are outside this boundary: this is cleanup custody, not a security sandbox. Without cgroup support, launch continues, but stopping any supervised conversation keeps its fence when cleanup cannot be proven. Older Worker records without group custody can prove cleanup only through a new host boot. Unknown cleanup blocks replacement and folder removal. New Mac Workers use individual launchd jobs. The signed Panels launcher stays alive while each job's release Node and command run beneath it. If the app cannot serve Workers, the job uses bare Node and reports one warning. Stop and recovery retain the same job identity. Older Mac processes retain their PID and birth checks, with a small check-to-signal race. A late tool adopted from a Linux root's session carries a similar, unlikely PID-reuse risk, though each signal still goes through that process's own pidfd.

Only Workers give way. Each runs at nice 10 and, on Linux, raises its OOM score to at least 0 before the backend starts, so the protected home outlasts it under memory pressure; its tools inherit that score. The Chief, Managers, and other conversations keep the home's settings. Everything shares the home's resource domain, with no separate Worker units. The [operator inputs](../ops/panels-environments/README.md#worker-processes) describe the inherited service properties.

Workers alone also get `WorkerScratch`: private tmux and screen socket directories, so their default servers stay with that Worker, and scratch disk storage. Scratch survives across turns and closes after confirmed cleanup. Account and login probes keep their own lifetime.

## Models and asks

A choice of backend, model and reasoning effort is always whole, and one function owns it (`server/conversation/logic/run_choice.ts`). The owner's pick is all three together, and a null effort means the model's own default. A message without a pick runs with what runs now. At the one edge where a send arrives, a partial body from an older app is completed against what runs: a missing model or effort keeps the current one. Past that edge a message carries a whole change or none. A conversation that exists keeps its backend, and a pick for another backend is refused. A conversation that starts uses the pick, or else the saved choice: the Ticket's, the Manager's or the Chief's. Every Ticket saves one when it is created, from what its creator named and its Worker type. An accepted pick becomes the Ticket's or the Manager's saved choice. A change rides the next message that is actually delivered. Each driver states whether its running child applies the change on the next turn, needs a fresh child, or refuses it, and a return to the model default always needs a fresh child. Codex switches model in place. Codex pins the effort when a thread starts or resumes, so Panels sends it there, and an effort change starts a fresh child that resumes the thread. Claude switches effort in place. A new Claude model starts a new child and carries the session across. Antigravity switches model and thinking level in place, choosing from agy's own lists. The executor protocol keeps its older three change fields, because a machine one release away still speaks them. This build always writes a whole change into them. The picker reads the model list from the machine that runs the conversation and shows only the newest version of each Claude and Codex model. A model is refused when a Ticket is created or saved, when a Worker restarts on it, when launch defaults are set, and when a message is dispatched. It is refused if it is disabled in the [Usage](usage.md) catalog. A Codex or Claude model is also refused if the machine that runs it does not offer it. That machine is a Ticket's own, and the conversation's recorded machine for the Chief, a Manager and every other conversation. The refusal names the valid choices. A refused dispatch stays in the notebook with its reason. A Worker step refused this way leaves the Ticket errored, and a restart on another model is the repair. A Ticket's saved starting choice belongs to [Tickets](tickets.md).

Permission asks are always shown and always wait for an answer. Headroom does not auto-approve and does not remember a grant. Claude and Codex can also ask structured questions. Production agents run with full tool access, so an ask appears because the agent chose to ask. An answer can carry an `operation_id`, which a phone with a bad connection sends so it can send the same answer again safely. The answer's notebook row keeps that ID as its receipt. A repeat with the same ID returns the saved fate even after the ask stopped waiting or a Worker restart gave the Ticket a new conversation, the same ID with a different answer is refused with 422, and `GET /api/conversation/conversations/<id>/answer-receipts/<operation_id>` returns the saved fate or `null`. A refused answer leaves no receipt. Answers without an ID work as before.

## The workspace for an agent

Each conversation starts in one folder and keeps it through resume and restart. A Worker starts in the Ticket's managed workspace. Panels clones its worktree from the Project's stored repository address and default branch on the execution machine, and stops if the clone fails. A Project without a repository address gets an ordinary Ticket workspace. Workers prepare dependencies and local configuration themselves. Existing native sessions keep their actual folder on resume. New managed sessions reuse the attached local checkout, including unpublished changes.

A first start can take minutes, because the clone runs before the agent exists. During that time the Ticket reads **Setting up**, with the working spinner, the current step (preparing workspace, then starting Worker) and how long it has taken. The machine that does the work declares it: each machine reports the steps from its executor start. The record closes when the Worker's first prompt lands or the start ends in any other way, including a failed clone, a withdrawn or expired start command, and a home server restart. Restart Worker refuses a Ticket that has been setting up for less than 15 minutes and says since when, because that Worker is alive. Nothing bounds a clone, and a machine that hangs or disappears mid-start never ends its start, so an older setup leaves restart available. The record lives in `ticket_worker_setups` (`server/ticket_workspaces/worker_setup.ts`).

The worktree and its sibling artifacts folder follow the lifetime in [Environments](environments.md#ticket-scratch). The Chief and each Manager instead start in a home folder of their own on their machine, made on their first start. On the server's machine that is `data/files/chief/` for the Chief, and the Manager's files folder for a Manager, beside the `artifacts/` the owner sees. On another machine, machine code keeps the folder and sends the Manager's `artifacts/` to the server, as for a Ticket. On that first start Panels writes a short router `CLAUDE.md` and `AGENTS.md` and makes `logs/` and `rules/`, each only when missing, and never changes them again. They keep their own notes, scratch files and rules there, and their role text names the workspace on their execution machine. A new configuration applies to new conversations. [Environments](environments.md) covers the server default.

## What comes back out

The owner can request a fresh recap from any agent. Chief can request one from any Manager or Ticket. A Manager can request one from its own Tickets. A Ticket cannot request one. The request clears the previous recap and sends the standard Panels instruction with the requester identified.

Automation sends a Ticket its [Worker steps](worker-steps.md), a Manager its goal and wakes ([Managers and Chief](managers.md)), the Chief a recap request, and any interrupted conversation its recovery notice, all through the ordinary send path.

The notebook feeds attention: messages to the owner, open asks, and failures become the marks the rail, [Review](review.md), and [notifications](notifications.md) read. Unread dots and working marks are per conversation, so a child Ticket's dot is not its Manager's. A working mark means a running turn or a running background task. A Ticket that is setting up shows the same mark, labelled Setting up. A failed Ticket turn wakes the agent who holds the Ticket's ceiling, or reaches the owner through Review when the owner holds it. Gated Ticket text changes only through [proposals](tickets.md#how-a-stage-advances). Files an agent writes are artifacts on disk, not notebook rows. Usage rows feed the cost lines on [Usage](usage.md). An agent asking for an API key is covered by [Credentials](credentials.md).

After each application save, Headroom updates changed conversation statuses and sends them to the browser. Server startup recalculates every status from conversation records and current runtime state. Plain SQLite edits remain possible.

The pane reads a stored view that is built from the notebook. When the app connection returns, an open, visible pane catches up from that record without another send. A hidden or collapsed pane still reconciles sends with unknown outcomes. During an update, the new server rebuilds stale views for the Chief, active Managers and unfinished Tickets before it accepts connections. Other conversations rebuild in the background, one at a time. Opening a waiting conversation moves it ahead of unopened ones. Its pane retries until the whole history is ready.

## Decisions that shape it

- One input path, so whatever an agent knows from Headroom can be read in its notebook.
- The fate reports delivery honestly, and nothing that may have reached the agent is retried automatically.
- Each real agent identity has one home and one login. Headroom launches children against those homes and keeps no copy of a credential.

## Code

- `server/conversation/`: the contract (`contracts.ts`), the core (`system.ts`), the notebook store (`record/`), the stored views and their rebuild (`views/data/rebuild.ts`), the live tail, attachments and video uploads, and deploy recovery. Each backend's adapter is a driver under `server/drivers/`; `server/drivers/acp/` is the shared ACP layer Antigravity runs on.
- `server/message_delivery/`: Send Message.
- `server/runtime/conversation_start.ts`: starting a conversation and choosing its folder.
- `web/src/components/conversation/` and `web/src/lib/conversation/`: the pane and composer.

_Last verified: 2026-11-26._
