# AGENTS.md

There is no immutable spec. `SPEC.md` was a starting point and has been retired: design intent lives in `DESIGN.md` and the current plain-language documentation. Code and focused behavioral tests establish correctness.

**PRINCIPLES.md** holds the standing engineering and design rules; they bind unless a live owner decision overrides them.

## Stack and system map
- For TypeScript server work, read [server/STYLE.md](server/STYLE.md) before changes. [server/README.md](server/README.md) describes the server's layout.
- The backend is the TypeScript server in `server/`. It runs on Node 22.18+ or 24 with Fastify and SQLite. Every home runs it, on any supported machine kind, and machine code runs on every joined machine. There is no intended home: see PRINCIPLES.md. `server/main.ts` starts it, and `server/core/start.ts` composes it. The schema starts from the frozen Python baseline in `server/core/database/python_baseline/`, which TypeScript owns. Later schema changes are TypeScript schema steps in `server/core/database/schema_steps/`, run by the installer before the server starts.
- Domain code is grouped by system under `server/`: `tickets/`, `managers/`, `projects/`, and others. Contracts live in each area's `contracts.ts`; framework-free rules live in `logic/`; HTTP routes live in `routes.ts`.
- `panels` is the CLI. Its source executable is `node server/cli/main.ts`, and `server/cli/commands.ts` declares the command tree. A command is `panels <thing> <action>`, and no group is named for a role. Agents mostly use `send-message`, `recap`, `review`, `ticket`, and `manager`. A removed name fails with its stated replacement. The Chief is a recipient of `send-message`, not a command group.
- Worker orchestration lives in `server/runtime/`. `worker_step_readiness.ts` is the whole readiness decision — read-only, no writes. `worker_step_start.ts` holds `start_ready_worker_step`, the per-Ticket flow that the mover (`server/needs/mover.ts`) calls for each open step opener: conversation busy check, one guarded write that makes the queued Step Attempt active (the attempt is the only state of control a Ticket stores — no run row), start or reuse the Ticket's conversation, compose the opener, send. Started and queued are both success; a refusal closes the attempt and queues a new one. Nothing watches a turn end. `conversation_start.ts` owns resolve/start/send/reset against the conversation contract.
- `server/core/changes/` is the payload-free, best-effort "something was written" signal. The database writer in `server/core/database/` announces its own commits, so no domain action carries wake or invalidation calls. The one way past it is a write with `changeSignal: 'silent'`, used where the writer has established that no screen is waiting for its rows, such as the conversation rows only an open conversation shows, which the live tail hands over directly. The mover is subscribed to the signal; SQLite and the periodic timer remain canonical. Clients hear the same signal as the `change` frame of the live socket (`server/live_updates/`). Its `attention` member fires only after a commit that left the `attention_changed` notice (`notice_after_commit`): an attention flag flip, a Review skip or a phone's Live Activity report. Notification delivery wakes on that, not on every commit.
- Conversation code lives in `server/conversation/`, and it is the only one: contract, core, record, live tail, and backend snapshots. Each backend is a driver package under `server/drivers/`. Every screen that shows a conversation and every worker step goes through it. `server/drivers/built_in.ts` lists the built-in drivers (Codex, Claude and Antigravity) in `BUILT_IN_DRIVERS`, and every backend list, route, installer file and app view derives from it. Backend keys are open strings: a key no driver serves, such as a stored `hermes`, reads back unchanged and is refused by name at launch. Antigravity (Google's `agy` CLI) runs over the Agent Client Protocol through the shared ACP layer in `server/drivers/acp/`.
- Frontend is Svelte/Vite in `web/`; the server serves the built `web/dist` app at `/` and Vite chunks under `/_app/`. Shared design assets remain in `assets/`: `tokens.css` and `app.css`; the Vite-owned GFM pipeline lives in `web/src/lib/markdownPipeline.ts`.
- A little Python remains, on purpose:
  - `scripts/panels_install.py` is the download that the machine join runs on Linux and on Apple Silicon. `scripts/check_published_http2.py` serves route recovery. `ios/scripts/` holds simulator scripts.
- Skill text is a row in `managed_skills`, and the row is the authority. Panels writes `data/skills/<name>/SKILL.md` from the rows whenever a database opens. Machine code (the executor) makes its own copies from the rows, and links every agent home — Codex, Claude, Antigravity — to its copies. The packaged `server/skills/seeds` tree is only what a database holding no skills is seeded from, and nothing consults it again: an edit there changes a fresh install and no running agent. Skills use `PATCH /api/skills/<name>`, atomic `POST /api/skills/apply`, `DELETE /api/skills/<name>`, and `PUT /api/skills/<name>/files` for a supporting file that lives only on disk. Worker and Chief routes remain compatibility adapters. `panels skill list`, `show`, `edit`, `apply`, `delete`, and `write-file` expose this system in the CLI. `panels skill check` reports a row naming a command, Stage or skill this build lacks; it reads the command tree from `create_commands`.
- The server allows only the owner and the Chief to change skills. The owner can edit directly. The Chief must first get the owner's explicit approval in chat for the exact change. If the proposal changes, the Chief must ask again. The server does not check consent. This rule also covers skill changes through Worker presets. Workers and Managers can send the exact proposal to the owner or the Chief.
- `docs/` is the live plain-language system documentation. `orchestration/tickets/` holds historical ticket plans, dispatches, and reviews.
- `data/` is gitignored runtime state: SQLite DBs, WAL/SHM files, logs, locks, and smoke artifacts.

## Worker conversation boundary
- **A database row, event, or browser update is not model context.** Only text that was actually sent into the worker's conversation is.
- To change what a worker sees, deliver the text as a real prompt into the worker's conversation. There is no second input path: no row a worker is expected to pick up later.
- If a design depends on the worker reading human guidance, prove the guidance reaches the actual prompt. Do not treat a database row, event-log row, or UI transcript line as delivery.

## Naming and restraint
- **Name things for exactly what they are.** Descriptive beats concise — an extra word that removes ambiguity costs nothing and prevents confusion later. A name should be self-evident: the ticket's status is `ticket_status`, an employee's session id is `conversation_id`. When names are right it is obvious where a new thing belongs — a new ticket status obviously goes in the status — so you extend a clear structure instead of guessing or fitting around.
- **Everything earns its existence; understand before you extend.** When handed something to build or plan, first work out what each existing thing actually *is* and why it exists — never fit around a structure you have not understood. Add nothing without a clear, stated reason: no speculative field, status, guard, or mechanism. If you cannot say plainly why a thing exists, it should not. When a plan — yours or a reviewer's — bolts on something that wasn't asked for or doesn't clearly make sense, cut it, don't accommodate it.

## Memory
- **Panels ticket fields, recap, and artifacts** — keep the current stage, evidence, judgment calls, next step, and blockers with the ticket that owns the work.
- **docs/** — a top-level view of each system: what it is for, how it works, and roughly how, with just enough detail to sense-check the design. `docs/README.md` is the map, and `docs/AGENTS.md` holds the rules. Plain language that a smart non-engineer can read. When you change a system, update its page in the same change at the same depth: trim before you add, and never add a page for a feature. A doc that describes removed machinery is a bug. History is git's.

## Verification
- For iPhone work, follow [permanent screen tests and one-off reviews](ios/README.md#permanent-screen-tests-and-one-off-reviews). Keep the five admitted screen methods separate from the review scheme.
- Prove each change to stored data in its own pull request. Use fictional records and files in the required server suite. Cite the assertions that show what changes and what survives.
- Register each new schema step in [upgrade_assertions.ts](server/environments/updates/installer/testing/upgrade_assertions.ts). Supply the old state and the expected result after the upgrade. The guard checks only that an entry exists. Reviewers must read the assertion and check that it catches a wrong result.
- Startup or update rewrites, file moves and deletions without a schema step need their own focused check. Extend [the release fixtures](server/environments/updates/installer/testing/release_homes.ts) when they exercise the affected path.
- Apply the test-admission policy in **PRINCIPLES.md** during existing plan and implementation review. Record each added test's distinct risk, existing coverage gap, chosen layer, reused setup, and any new connected case or browser host cost.
- Record each iPhone screen and Playwright case's reason in [the test inventory](scripts/test-inventory.json), including opt-in cases. Required pull request checks enforce the inventory and the server and web runtime case limits. Get separate Chief approval for a higher limit.
- **A check follows a piece of work, not a file and not an edit.** Finish what you set out to do, then run the narrowest check that proves it. A broad suite re-run when nothing since could have changed it proves nothing, and at a hundred repetitions it is not a detail of the work, it is most of the wall clock.
- There is no single command that checks everything. Run the checks yourself, pointed at what your work touched, and read the output. A tool that is missing or a suite that skipped says so on screen, which a wrapper reporting one number does not.
  - Server: `scripts/dev npm --prefix server run check` for types, `scripts/dev npm --prefix server run test -- <file>` for vitest, and `scripts/dev npm --prefix server run format:check`.
  - Browser app: `scripts/dev npm --prefix web run check` and `scripts/dev npm --prefix web run test -- <file>`.
- Test processes run side by side, so a test must not write outside its own temporary directory: not into the repository tree, or a fixed path or port. Give it its own copy instead.
- [tests/e2e/README.md](tests/e2e/README.md) covers Playwright for Chromium and Electron. Run browser checks on hosted CI. Local inventory discovery lists the tests without starting a browser or server.
- Command forms. Give a vitest path relative to `server/`, for example `installation/home.test.ts`. A path that starts with `server/` matches no test, and the filter is a substring.
- Format only the files you changed, from the checkout root: `server/node_modules/.bin/prettier --write server/<file>.ts`. Never run `npm run format`, because it rewrites the whole tree. Never pass prettier a folder, because it rewrites JSON fixtures that tests pin by hash. `npm --prefix server exec prettier` resolves paths from the root and silently changes nothing.
- `scripts/dev` runs only `npm`, from the checkout root. Run Node scripts with plain `node`, for example `node server/core/database/tools/generate_seed.ts`.
- Before you open a pull request, also run the CI steps that your change can fail: `node server/tools/check_driver_names.ts` and `node server/core/database/tools/generate_seed.ts --check`. For iPhone work, run both `ios/scripts/test-offline.sh` and `ios/scripts/test-system-models.sh`.
- To dogfood, start `server/test_host.ts` with `PLAN_TEST_MODE=1`, as the `railServer` fixture in `tests/e2e/support/server.ts` does. `server/main.ts` in test mode has no conversation system or update runtime. Build `web/dist` as a real folder, because the server refuses a symlinked `web/dist` or `assets`.
- Run a baseline or final suite only while no other agent edits the worktree.
- Tests and checks use the machine's normal agent logins. Never create separate logins, API keys or credential homes.
- **Never launch a changed copy of a signed app.** macOS checks a Developer ID bundle before any app code runs. A launch of a copy with changed files puts a "damaged" dialog on Khushal's screen, and window hiding cannot stop it. Before you launch a signed `Panels.app` or any release bundle on a Mac, run `spctl --assess --type execute -vv` on that exact bundle. If the check fails, do not launch it. To test released code, run stock Electron at the release's Electron version against the release's unpacked app files, with no copy of `Panels.app`. `spctl` rejects stock npm Electron as an ad hoc build, and that is expected. Instead, check that it has no `com.apple.quarantine` attribute, that it is an unchanged npm install at the release's version, and that it runs a plain app folder.
- Use Playwright only for a material risk that needs a real browser. Name the risk, the boundary, and why a cheaper layer cannot prove it. Use a live server only if the risk crosses that connection. Test other frontend behavior in `web/tests`.
- Independent reviews may use a fresh sub-agent; the Codex CLI is not required. Use one focused review wherever a second pair of eyes materially improves confidence: completed work against its contract/design, intricate correctness logic, or a combined diff before integration. A second round is only for a concrete unresolved finding. Surface the review output and address or refute each point in writing.

## Operating model: do the work, delegate with reason
- **Do your own Ticket's work.** A sub-agent costs a new context, so start one only for a clear need: a large independent sweep whose file dumps you do not need, truly independent work that runs in parallel, or an independent review. Small and medium work, glue, and fixes stay inline.
- **Parallel work is a choice, not a default.** Split work only when the parts are independent and each part is large enough to pay for its own context. Never let two agents write the same files at the same time. Decide from file overlap which parts can share the worktree.
- **A sub-agent does not fan out by default.** It starts its own sub-agents only when its brief says that it can.
- **Brief a sub-agent to stand alone.** Give the goal, the decisions already made, the files to read, and the scope. A sub-agent does not invent shapes, does not modify contracts, and does not touch files outside its brief.
- **On Codex, start a sub-agent with `fork_turns="none"`.** The default, `all`, copies the whole parent conversation into the child, and that multiplies cost. Pass the full history only when the child truly needs it, and say why in one line of the brief. Claude sub-agents already start from their brief, so this asks nothing new of Claude.
- **Large or risky work can use a staged pipeline.** Write the plan, have it reviewed, implement, review the diff, then integrate serially. Use only the steps that the risk justifies, and record why.
- **Pick the model, then brief to it.** Opus is the default. Sonnet is for speed on a specific, well-bounded job, so brief it tightly. Fable is for large orchestrations and is rare.
- Spot-check the load-bearing code yourself even when reviews pass: the proposal resolver, the Step Attempt transitions, planning-date math, and the migration parser.
- Work is done when its named checks pass and any review reports no unresolved violations.

## Worktree and server flow

- Panels creates the Ticket branch and worktree before the Worker starts. Use that
  worktree through resume and restart. Do not create or remove Ticket worktrees.
- Each Ticket folder has `worktree/` for code, dependencies, and scratch, and
  `artifacts/` for documents and evidence. Use the paths in the Worker prompt.
  Panels clears the checkout and its scratch when the Ticket ends. Commits that are on no
  origin branch, tag or pull request keep only the code, until day seven. After seven days
  it clears the remaining Ticket folder, including artifacts, except `logs/`. Artifacts
  inside the checkout leave with the checkout. A deleted Ticket loses its whole folder
  except `logs/` at once, unpushed work included.
  See `docs/environments.md`.
- Workers still install dependencies, commit, push, open pull requests, and perform
  approved merges. Fetch the integration target before integration. State the base
  and final checked commits in the implementation evidence.
- Set up the worktree's dependencies, environment inputs, generated prerequisites,
  and local runtime state, then verify that its source, dependencies, configuration,
  and state resolve to that worktree.
- Install only what the task needs, when it needs it, with the normal commands:

  ```sh
  npm ci --prefix server
  npm ci --prefix web
  npm ci --prefix agent_backends
  ```

  In a Worker, `npm ci` can hard-link `node_modules` from the machine's shared npm
  dependency cache. Its files are read-only and shared with other checkouts. Before you
  edit one in place, replace it with a private copy:
  `cp FILE FILE.copy && mv FILE.copy FILE && chmod u+w FILE`.
  `npm install` and `npm uninstall` replace files, so they are safe. If a shared tree
  looks incomplete, run `PANELS_NPM_DEPENDENCY_CACHE=off npm ci` to install your own.
- Use the launcher for npm:

  ```sh
  scripts/dev npm --prefix web ci
  scripts/dev npm --prefix agent_backends ci
  scripts/dev npm --prefix server run check
  scripts/dev npm --prefix web run check
  ```

  `scripts/dev` launches npm without a filesystem safety scan.
  Keep development dependencies and runtime state independent of the deployment.
  General prevention and race-free filesystem containment remain uncommissioned.
  Development and verification run in independent worktrees, never the installed tree.
  The artifact digest detects damage after a write. Do not add cache exclusions.
  If a write reaches the installed tree, report it and leave it in place. Do not clean it.
  Repository review or merge does not install enforcement into the deployed release.
- Run `env | rg '^PLAN_(DB_PATH|LOGS_DIR|DISPATCHER_LOCK_PATH|SERVER_CONTROL_SOCKET)='`
  and confirm any printed path resolves to the worktree before using its runtime.
- Test databases must sit in a private temporary directory.
- When testing, browsing, computer use, exploration, or other active work needs
  running services, survey current port use, select available ports, start the
  services, and stop them when that active work is finished. If a port is taken during
  startup, select another and retry.
- Keep the worktree's database and other local state in the Ticket workspace.
  Panels owns their removal after the Ticket ends.
- At Consequences, push the Ticket branch and open an ordinary pull request into
  `staging`. Write an ordinary note about the change. Write the final
  description before you open the pull request, because an edit restarts
  `typecheck (merged tree)`. Three checks are required on `staging`:
  `typecheck (merged tree)`, `server-suite / server (22)` and
  `web-suite / development tools (ubuntu-24.04)`. Wait for all three
  to pass, merge the pull request explicitly, and verify that it merged.
  Stop the services you started. Leave workspace removal to Panels.
  If an old direct push to `origin/staging` is rejected,
  use this pull request route. If GitHub refuses the merge because of conflicts,
  bring current `staging` into the Ticket branch. Resolve the conflicts, verify the
  resulting revision, and push the branch. Wait for fresh passes of all three required checks,
  merge the pull request explicitly, and verify that it merged.
- Open a `staging` → `main` pull request only when the user explicitly requests a
  release. Deployment from `main` remains a later user action.

## Conduct
- Integrate only after the final checks pass; investigate failures rather than advancing over them. Do not use repeated broad verification as the implementation loop.
- Blocked three attempts on the same problem → record the blocker on the ticket and change approach materially, not the same idea harder.
- Do not ask questions mid-run. Delegated choices are yours; make them and record them on the ticket.

## Project notes
- Node 22.18+ or 24 for `server/`. Run the server from a checkout with `node server/cli/main.ts serve`. DB and logs live under `data/` (gitignored).
- Frontend reactivity is `commit → contentless change signal → coalesced mounted-resource version probe → changed body reads`. Generic domains register authoritative source revisions. A body and its version enter the query cache together from one coherent source read. Unknown resources and failed probes retain explicit mounted-query refresh. Navigation and conversation tails keep their own scoped paths. A browser write ends when the server answers; `mutateJson` then starts the same version probe at once and does not wait for it, and no code invalidates every query. Every browser request has a time limit at `clientFetch`. See `docs/live-updates.md` for the five rules. Inactive decoded query bodies are bounded by 64 entries and four MiB, counted once at admission, with LRU eviction and the existing age limit. Drafts and outgoing messages are outside that cache. Artifact inventory remains an explicit selected-only refresh fallback because direct filesystem writes have no DB revision.
- One canonical writer function per state transition. Agents (claim-carrying requests) write proposals only — the proposal resolver is the single door to canonical values.
