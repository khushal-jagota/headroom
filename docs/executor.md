# Extra machines

Extra machines let Workers use files, apps, provider sign-ins, and permissions away from the home. The home keeps the authoritative Tickets, conversations, and work record. An extra machine does not become another Panels server.

Linux x86_64 and Apple Silicon can each host the full Panels home or join another home as a machine. The same message and attachment delivery contract applies with either kind of home.

Several machines can pull work from one home. Each Ticket names its destination. Each other conversation, such as the Chief or a Manager, records its machine when it starts, and a new conversation keeps the machine of the one it replaces. At install that machine is the server's machine. Every conversation runs through the machine code of its machine, and the server's own machine is no exception: its machine code holds the home identity, so the work that points at the home is its work. A machine receives only work for its destination. If that machine is away, its work waits. There is no fallback destination and no direct path.

Apple Silicon and Linux x86_64 machine code use the same pull link and Worker supervisor. The first-install command sets up the server and separate machine code at one revision. It connects the first machine automatically through the local executor link, with the home identity. The join command adds another machine through its own credential. Enrollment screens remain outside this system.

The TypeScript Mac executor gives each new Worker its own launchd job. A saved job label identifies that launch through stop, crash cleanup, and executor recovery. A restart waits for the old job to disappear. After job removal, a best-effort sweep stops same-user tools that retain that job's environment marker. Tools can clear the marker, so the sweep logs this limit and never blocks restart. Historical records still use exact process birth evidence until their old launches retire. Linux retains its cgroup custody.

## The pieces

Each extra machine has its own credential, presence, command mailbox, and current process identity. Its journal and durable outbox remain on that machine. The home runs one executor owner for each registered destination through a shared registry.

```
 Extra machine A                           Home
  credential, lease ────────────────────▶  A presence and current process
  command poll ◀─────────────────────────  A command mailbox
  journal, results, outbox ──────────────▶  A assignments and receipts

 Extra machine B
  credential, lease ────────────────────▶  B presence and current process
  command poll ◀─────────────────────────  B command mailbox
  journal, results, outbox ──────────────▶  B assignments and receipts
                                            Tickets and conversation record
```

The server has no native launch fallback. It passes execution paths as values, and only the named machine checks those paths. Machine code owns provider logins, skill links, process supervision, workspace preparation, and removal. Every Worker receives instructions to load Panels skills through its skill tool, on every backend and machine.

Each machine saves the server address, its durable identity, and the highest move number that it accepts. The first contact checks the server. Normal requests use the saved address and identity without a separate check. After a failed request, the next request checks the server again. The server refuses a different identity or move number before work. The machine refuses work from a different identity or an older move number. A normal answer can supply another HTTPS address, which the machine checks before use. The saved address survives service and runtime restarts on Linux and Apple Silicon.

A moved server opens only an address responder, and every machine follows its new address. [Moving the server](#moving-the-server) describes the move.

The extra machine opens every request. A lost connection does not lose ownership or decide whether work ran. Catalogs, update progress, files, and workspace access follow the authenticated destination too. Display names, icons, and colors do not grant authority.

An extra machine normally reaches the home at its trusted HTTPS origin, and the Tailscale login proves the request came through that ingress. Machine code can also run on the home's own machine and account. Then its home address is the local executor link: a socket file at `executor-link/server.sock` in the server's data folder, in a folder only that account can open. The link takes the place of the Tailscale login. It serves executor routes and the server identity check only, and it never grants owner authority. Machine code on the link keeps it while the server is active, and follows a new address only after a move. If the socket path is too long for the system, the server runs without the link and logs that. The machine credential still says which machine is asking. Before each connection, machine code checks that the folder and socket belong to its own account, so it knows the other side is the home (`server/core/http/executor_link.ts`, `server/executor/machine/transport/sessions.ts`).

An agent of machine code runs `panels` through its machine code. The home judges each request by the identity of that agent, with the same ordinary authority as for a local agent, so a Worker, a Manager and the Chief keep their commands on every machine. Ticket writes commit together with their receipt. For an agent message to the owner, home commits the visible message, retained files, and original receipt together. Receipt replay returns that same answer after later writes or a home restart. A message to an agent answers at acceptance too: home commits the full message, its files, its receipt, and the recipient's delivery obligation together, and the recipient delivers it afterwards. Neither kind waits for native conversation work. A dispatch reservation left from before delivery journals takes its answer from the recipient's conversation event with the same ID, and stays uncertain without one. Each other write gets one receipt too, and a lost reply leaves it uncertain: nothing repeats it. All machines belong to one owner. Machine isolation covers transport: commands, child authority, receipts, files, and workspaces. It does not change ordinary agent permissions.

Settings → Machines shows availability, current Worker activity, and Tickets that wait while a destination is away. Unknown activity stays unknown. A Ticket stores its destination as `machine_id`. Its `locale` is derived from it; see [Tickets](tickets.md).

## Credentials and the original Mac

The owner registers an extra destination from Settings → Machines (Add a machine) and obtains one join command and its private credential, both shown once. The page takes the home's trusted HTTPS origin from the home's own configuration and refuses to issue a command when none is set. The `panels machine join-command` command does the same for a terminal that has owner authority, and its `--home` also accepts the local executor link's socket path for a machine that joins on the home's own account. With `--server-machine` and no name, it issues the home identity's credential instead of a new machine. That joins the machine code on an existing server's own machine, and it replaces any earlier home credential. The same command runs on a Linux x86_64 machine and on an Apple Silicon machine. It needs `curl` and Python 3.11.8 or newer. The command downloads the public setup script at the home's exact release revision. The script downloads the release's machine code for that system, installs it as a user service, and waits until the home accepts its lease. If a step fails, the setup removes what it made. On an Apple Silicon machine the machine code brings its own Node, and the service is a LaunchAgent. It starts a launcher app that the release signs with the project's Developer ID. macOS keys folder permissions on that identity, so the person who joins needs no signing identity, and permissions stay when a later release changes the launcher. The [installation notes](../ops/mac-executor/typescript-installation.md) give the fixed paths and the recovery steps. The command always names the trusted HTTPS origin or the local executor link of the same home that issues the credential. A credential permits executor requests for one destination. Replacing it invalidates the old credential. The home normally stores only a verifier. During the original Mac handover, it also keeps the pending credential until the handover closes.

The original Mac has a one-time transition from its existing authority. The first upgraded runtime requests its credential automatically and saves it privately before its work loops start. That runtime is an update trial, and the Mac supervisor keeps it only if it confirms in time. So the old authority stays open until the supervisor's decision to keep it is final: the supervisor's saved selection names this trial, and no attempt is pending. The runtime then sends a credentialed close request, and retries with backoff until the home accepts. That request closes the handover: the old authority closes permanently, and the pending secret is removed. That closure survives home restarts and migration replay.

Until the handover closes, the home accepts both the credential and the old authority. Every supervisor reverts only before its saved selection names the trial. So a trial that crashes, or whose confirmation misses the supervisor's window, falls back to a runtime that can still lease and report the revert. The fixed supervisor needed no change for this. Each start of an upgraded runtime asks for its credential before it uses its saved file. While the handover is open, the home returns its pending credential, or a new one after a home database restore. After closure, or when the home is unreachable, the Mac uses its saved file.

The home log records issuance and closure times with the executor incarnation.

Until the handover closes, the old trust proves the owner login and the claimed executor ID. It does not prove the physical device. Under the accepted transition exception, another device under that login can take the original Mac's one-time credential. The operator replacement command provides recovery. A lost reply or a crash before the private save permits another fetch of the same credential, including after a home restart. The home never silently issues another credential.

After the handover closes, every executor request needs the credential, including update requests. A previous runtime that lacks credential support cannot regain the old authority after rollback.

A home from before this rule closed the handover at the trial's credentialed "current" report, before the supervisor kept the trial. If that trial died or missed its window, the supervisor restored a runtime that the home refuses. A current home with a runtime from before the close request keeps the handover open until the Mac keeps a runtime that sends it.

## Starts and presence

Each machine has its own automatic-start capacity and pacing. These limits cover preparation and delivery until positive acceptance, not the number of running turns. Each machine keeps priority and one start slot for supervisors, and a supervisor start counts against its own machine. An away or occupied destination cannot consume another destination's start capacity.

Presence comes from leases, judged by the home clock. A silent machine becomes away. Its running Tickets pause in the home's view, while the machine retains output for later delivery. Work never moves to another destination because a lease expires.

A lease reads pending work and the current cleanup evidence. The slower workspace maintenance pass refreshes retained history. Startup and explicit Worker actions still refresh their cleanup evidence directly.

On each machine, background and start-time cleanup refreshes run in order. A start checks its Ticket after any older refresh has finished, so an older scan cannot replace its newer evidence. Native child starts and mailbox polling remain independent of that reconciliation.

Each machine has one current process incarnation. A restart replaces only that machine's old incarnation. The home refuses stale process requests. The new process can replay its own machine's retained output under the existing assignments. It cannot replay another machine's output.

## Commands and output

Commands wait in the home's durable mailbox until their destination fetches them. A prompt stays pending and its conversation stays busy until the native agent accepts it. Mailbox placement alone does not establish delivery. The executor journals a command before it runs it. A duplicate returns its saved result instead of another execution. Journal tombstones prevent repetition after a home database restore. Commands for one conversation retain their order. Different conversations can progress independently.

The machine compacts each command after the home acknowledges its result and required outputs are published. It retains start and stop records for cleanup. At upgrade, the journal compacts older eligible records in small batches and saves its progress across restarts.

When a backend's initialization times out on a machine, the executor keeps the waiting prompt in order and makes a bounded attempt to start a fresh child. It first proves the failed child has stopped. If startup still fails, or cleanup is uncertain, it reports the failure instead of risking a second child. It never retries a prompt that may have reached an agent.

The outbox saves each durable event before delivery. Each conversation sends its numbered items in order. The home commits each item and its receipt together. A duplicate receives the stored receipt. The home checks each sender against its own machine, including message delivery and duplicate receipts.

For a machine’s send to Chief, the home allows 15 seconds to take custody. If this wait expires, the sender receives a saved refusal and can send again. The expired attempt cannot enter Chief’s conversation. The sender’s next item can proceed, and a replay receives the saved result.

A synthetic prompt failure names its outcome. When a definite refusal belongs to a reserved prompt, the home records its receipt without waiting for that prompt. The prompt owner records the outcome and still waits for exact-child stop proof before a replacement starts. Uncertain failures retain the ordinary ordering. The home retains the synthetic receipt by submission identity, so a regenerated event cannot apply twice. Failures already recorded by an older executor remain unmarked, including after replay, because their delivery cannot be inferred safely.

During a home update trial, the home defers new result receipts. Extra machines retain output until the healthy home or restored previous home accepts it. A rollback never removes an accepted result from that boundary.

Agent text deltas, tool progress, finished messages, and lifecycle events enter the same ordered outbox before delivery. The home presents text deltas and progress as transient updates, while completed messages and lifecycle events form the historical record. The machine retries transient failures within a finite delivery window. At expiry, it retains the failed content and shows the failure in its local status and log. A lost reply leaves the result uncertain, even when the machine stops its attempt. Later items can proceed, and conversations share delivery capacity fairly. Native command failures also reach the conversation core directly, so artifact delays cannot leave a failed turn active. A native refusal to steer into an absent turn does not end the turn at once, because the agent's real ending can still be on its way through the outbox. The home waits 60 seconds. If no ending arrives, it ends the turn as completed and keeps the turn's late closing events.

Ticket files travel apart from items. An item never carries a file and never waits for one, so a message that links a new file can arrive a few seconds before the file does. After each item and at each start, the executor compares the Ticket's `artifacts/` folder with the versions the home confirmed. It sends each new or changed file once and removes each file the folder no longer has. A failed file retries without delay to any item or to the other files. The home accepts a file only for a Ticket or a Manager that runs on the sending machine, checks its bytes on a separate thread, and then puts it in the Ticket's served folder. A matching digest does not grant another machine access.

Machine code on the local executor link works in the server's own folders, not in its own data folder: `data/files/tickets/` for Tickets, `data/files/chief/` for the Chief, and `data/files/sprint-items/` for Managers. A work folder there is also its served folder, so each file is stored once and machine code sends no files. The folders keep the paths that they had before machine code ran them, so agent sessions resume in the same place. The folders of other machines' work hold only served files, and machine code leaves them alone. Machine code on an HTTPS address keeps its own folders. It sends a Ticket's or a Manager's `artifacts/` folder to the server. The Chief sends nothing, so the server serves only the Chief home in its own data folder.

A Manager or the Chief puts a named file into a Mac Ticket with `panels send-message --ticket TICKET_ID --file PATH`. Repeat `--file` for more files. The home keeps each file with the message, and the Mac executor downloads it before it delivers the prompt. The prompt names each file and its local path. The file is not in the Ticket's `artifacts/` folder, because that folder syncs only to the home. The [shared attachment policy](conversations.md#attachments-in-composers) applies to these files.

Each Worker uses its own local Ticket workspace. The executor transfers prompts, skills, and the Ticket's `artifacts/` folder. It does not transfer the private worktree, its dependencies, or any other file in the Ticket folder. The home checks that the machine owns the folder and that the Ticket still qualifies for cleanup. See [Ticket workspaces](environments.md#ticket-scratch).

Agents can send a proposal back with `panels ticket send-back TICKET_ID` and guidance
on stdin, from `--message TEXT`, or from `--body-file PATH`. The executor
checks Home support before it saves the submission. An older Home returns an update
request without queued work. An older executor still refuses the command locally.

Home checks the sender's current assignment and ordinary Ticket authority, then uses
the same send-back resolver as the direct CLI. Guidance enters the Worker's prompt
through the existing delivery path. The decision and receipt commit together. A lost
reply can return the original receipt through `panels executor retry SUBMISSION_ID`.
Mac and Linux receive this support through their versioned runtime update channel,
which preserves their journals and outboxes.

Machine code also owns provider sign-in, allowance reads, and application previews. Backend cards and actions select one machine. Provider credentials stay on that machine. Preview traffic reaches the reader through the server's existing HTTPS address and a restricted connection that machine code opens. HTTP streams and WebSockets use that connection. Native process checks stay with the application. See [Previews](previews.md) and [Usage](usage.md).

After a server move, the owner can separately choose “Move everything” to its new machine. This moves unfinished Tickets, active Managers and the Chief through the ordinary [work move rule](tickets.md#where-the-worker-runs). Each gets a fresh conversation from its record. The old machine stays attached and keeps its work folders. Each item shows its progress and final result, so a partial move does not look complete. The owner can leave and return while the batch runs.

## Command runs

A command stage runs one shell command for a Ticket on the Ticket's machine. The home puts the run in that machine's mailbox with the command text, a time limit and a context. A machine that is away gets it when it returns. The home refuses a run for a machine whose code does not say that it supports runs, and that machine keeps all its agent work. The home Ticket uses the same path through the home's own machine code.

Machine code prepares the Ticket workspace as a Worker start does, then runs the command in `worktree/` under the Worker supervisor. The run has its own supervisor record, so it never stops or replaces the Ticket's Worker. Machine code writes a context file for the command and names it in `PANELS_COMMAND_CONTEXT`. The file holds the home's context and this machine's paths. Machine code removes its own settings from the command's environment, so neither file nor environment carries a secret.

Each run keeps a record in the Ticket's `artifacts/command-runs/<attempt>/`. The record holds the command text, the start and end times, the ending, the exit status, the output (`output.md`), the last part of standard error (`log.txt`) and the head commit at the start and the end. When the two head commits differ, the result says that the checkout changed. The result carries the output up to 256 KB. A larger output carries its first part, says that it was cut and links `output.md`. Machine code reports facts: the command exited with a status, ran past its time limit, was stopped, or was interrupted. The home decides what they mean.

The result goes through the ordered outbox on its own stream, keyed by the attempt. The home accepts it once and gives it to the Ticket core in the same transaction, which decides what the run means for its stage (see [Worker steps](worker-steps.md#command-stages)). Until the core's receiver is bound at startup, the machine keeps the result. The journal owes every run one result. If machine code restarts during a run, its next start reports the run as interrupted, or sends again the result that the run record already holds. If a new machine process never received a run, the home ends the run as interrupted. A machine code update waits for running commands, as it waits for agent turns. A stop goes through the mailbox. A run that no machine process took yet ends at once as stopped.

The command's `PATH` holds the release's `panels` and the machine's agent CLIs, so a stage can call a [ready command](worker-steps.md#ready-commands) by name. A ready command needs no other delivery.

A `panels` call from a running command has its own identity, the Ticket and the attempt. Machine code lets one request through with it: `panels credential read`, which asks the home for one key by name (see [Credentials](credentials.md#keys-for-command-runs)). It refuses every other request. Machine code keeps each key value that it passed to a run, in memory only. It writes `[redacted:NAME]` in its place in `output.md` and `log.txt`, so the result and the proposal body never hold it either.

## Restarts and recovery

A graceful server restart leaves machine code and its current agent turns alive, including machine code on the server’s own machine. The server preserves mailboxes, assignments, results, and receipts, then adopts the same remote children. Pending prompts remain busy until their existing native result arrives. Neither path sends the prompt again.

Agent commands wait through a server pause of up to five minutes, with two additional minutes for reconnection and the response. Reads retry transient connection failures. Writes retain their original submission identity and return the saved receipt. The server retains admitted generic requests through their final response and receipt before graceful shutdown completes. After a forced kill, a generic relayed write without a committed final receipt remains unconfirmed, even if its effect occurred. It is never executed again.

Machine code retains output and events during the pause and delivers them in order after reconnection. If the delivery window expires, the local failure retains the content and an unconfirmed result. A timeout does not prove that a write failed.

An executor restart preserves its journal and outbox. The home separates commands that never ran from uncertain deliveries. It waits for each affected conversation's retained output before recovery. Proven undelivered prompts can start afresh. Other interrupted turns recover as after a deploy: a Ticket resumes its step, and another conversation receives the recovery prompt. A timeout alone never proves refusal or process termination.

Each executor uses the shared Worker supervisor. It records exact process ownership and retains cleanup fences when termination remains unknown. Cleanup for one machine does not target another machine's processes. Native platform limits remain separate from protocol correctness.

## Moving the server

The owner can move the server to another attached machine: Settings → Machines → "Move the server here", with the new server's HTTPS address and its port on that machine. The owner supplies the network route and certificate. Panels checks the address before the switch.

```
 Old server                               New machine (its machine code)
 refuses while an update runs
 package for the new machine ───────────▶ copies the state files (old server still runs)
 PAUSE: writes held, machines keep output
 database copy, changed files ──────────▶ checks every file against the checksum list
                                          installs the server around the copy, held
                                          checks database, health, and a test job
 SWITCH ◀──── checked ────────────────── new server takes move number + 1
 answers with the new address only        machine code changes to its local link
```

The old server leads the run and keeps it in `move-attempt.json`, outside the database. It gets the sealed server package for the new machine's system at its own revision: first from its package cache in `server-move/packages/`, otherwise from the release. A move starts only when no update runs, and no update starts during a move. The pause uses the same write gate as an update and ends within five minutes, the time that machine code holds agent commands and output.

The new server starts held: it answers its health check, the server link and the local executor link, and does no other work. It switches only after four checks pass: every file matches the list, the database is whole at the same schema revision, the server is healthy at the revision, and the machine code on that machine got and answered a test job over the new server's local link. The old server then checks that the address answers for the same server, writes its point of no return, and lets the new server take the next move number and the Home mark. Until that point, any failure removes the new copy and lifts the pause, and a restart of the old server ends the run the same way. After it, a restart of either server finishes the switch.

A moved server opens only an address responder. It does not initialize the conversation record, recover updates, or start work services. Every machine follows the new address. The old server folder stays on disk. Machine code on the old machine keeps its home identity and its work folders in that folder, so its Tickets, the Chief and the Managers continue there with their sessions. It saves that folder choice, and from then on sends Ticket and Manager files as every other machine does. Database writes that the old server makes after its copy, such as leases, stay with the old copy.

## Updates and health

Extra machines never hold the home update. The home asks them nothing before it installs, and their Workers keep running.

Each machine updates itself once the home runs the new release and its machine payload changes. A content identity separates machine bytes from the release revision. A machine with the same payload reports the update as current without a restart. Older runtimes retain their existing revision check. It downloads the runtime while its Workers still run, and a newer target replaces a download in progress. The replacement is an ordinary executor restart: shutdown stops each Worker within a fixed limit by its launchd job or cgroup. It never waits for proof that a Worker ended, for outbox delivery, or for the home to answer. If shutdown fails or outlasts its hard limit, the runtime exits anyway and the next runtime stops what remains. The replacement is a new process incarnation with the same journal and outbox, so the home recovers interrupted turns as after any executor restart.

A runtime that fails to download or to confirm its connection stays failed for that request, and the previous runtime keeps working.

A machine update replaces the startup service, supervisor, and runtime together. On Mac it also installs the signed launcher. The existing runtime passes the verified release to a separate update job. That job stops the old service and starts a trial through the new service. The new supervisor must confirm a fresh authenticated lease before it admits work. A failed trial restores the previous service, launcher, and runtime. A first move from Apple Development to Developer ID can require macOS consent again. Later Mac updates preserve the signing team and designated requirement. The data folder retains journals, outboxes, credentials, files, and logs across updates. Before a supported executor exits, the home saves permission for the exact request and verified archive. The machine can confirm that trial after the home restarts with a newer offer. The home defers another activation for that machine until the trial completes, rolls back, or expires. Other machines and the home update continue. Update offers and progress belong to the requesting destination. Each executor reports its platform with authenticated requests. Update offers select an archive for that platform and the executor role. Content-addressed archives can share storage without sharing update authority. Linux archive downloads start only for registered Linux machines. Their failures do not block home or Mac updates. The home remembers rejected archive bytes for its process lifetime. The home retains two Linux archives.


Releases ship the TypeScript Mac executor with its own Node runtime. Its first installation on a Mac is a separate owner action, by the [installation runbook](../ops/mac-executor/typescript-installation.md).

Each executor reads the same driver list as the home. Each driver supplies its launch, model list, home folder and skills folder for that machine. The executor is the only program that puts skill links in those skills folders. It makes a missing skills folder, but the provider home must exist. A start or model list request for a backend the machine has no driver for is refused with that reason. It never falls back to another backend.

The home and executor use protocol 28. The home also accepts the protocol one version below and one above, which is what an adjacent release can speak. Each side ignores message fields it does not know. A turn ending may say whether its child can take another prompt; a Mac that leaves this out means the child is reusable. The backend key on the wire can be any driver slug. Each lease lists the driver kinds its machine runs. A machine that lists none runs no backend. The home refuses a remote start for a backend its machine does not run before anything reaches the mailbox, and asks a returning machine for model lists only for the backends it runs. An executor further away receives refusal with its update offer. Before the original credential handover, its existing authority still permits its recovery update. After handover, updates require its credential too. See the [Mac installation runbook](../ops/mac-executor/typescript-installation.md) or [Linux installation runbook](../ops/linux-executor/installation.md).

The stall checker watches outstanding waits. Each machine's presence clock controls waits that depend on that machine. A sleeping machine does not accrue another machine's awake time. Home-only waits use elapsed home time. The separate watchdog can alarm when the server's own checker stops.

Presence cannot distinguish a sleeping machine from a stuck process that sends no leases. Long model silence can resemble a stalled turn. Home restarts can lose some accumulated presence time. Physical sleep, power loss, permissions, and native process cleanup need checks on the actual machine.

## Cost and storage

The home retains a bounded set of database connections across machines for frequent runtime requests. If all retained connections are in use, an operation opens and closes a temporary connection. It never waits for a pool slot. Each operation retains its own transaction and commit participants. Shutdown closes retained connections.

Credentials, presence, catalogs, and runtime owners grow with machine count. Journals, command tombstones, incarnation records, and receipts grow with work history because duplicate protection requires them.

Leases carry one machine's bounded state and update offer. Command polls carry a bounded page of that machine's mailbox. Idle polls do not acquire the database write lock. Polls do not transfer the machine inventory or completed command history. Admission follows pending reservations, and health checks follow machines and outstanding waits.

## Code

- `server/executor/`: shared protocol, registry, transport, journals, mailboxes, files, and replay.
- `server/executor/machine/`: the TypeScript executor for every machine kind, and its packaging. Installed machines start from `server/executor/mac/entrypoint.ts`, so that one file keeps its old path.
- `server/command_runs/`: command runs. `machine.ts` runs them on a machine, and `home.ts` records them and takes their results on the home.
- `server/machines/`: destinations and credentials.
- `server/server_link/`: server identity, address checks, and the machine’s durable move floor.
- `server/server_move/`: the move run on both servers. `server/executor/machine/server_move/`: its steps on the new machine. `server/installation/move.ts`: the installer's move mode.
- `server/conversation/start_admission/`: automatic-start capacity and pacing.
- `server/conversation/deploy_interruptions/`: retained adoption and interrupted-turn recovery.
- `server/stalls/`: wait checks and watchdog.
- `server/environments/linux_executor/`: Linux executor archive, installation, systemd user service, and private enrollment entry.
- `server/environments/updates/machine/`: shared destination-specific executor offers and archive cache.

_Last verified: 2026-12-07._
