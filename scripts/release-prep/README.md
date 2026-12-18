# Release prep scripts

These are the scripts of the 26 Nov rehearsal of release e40325811 on a copy of live. They are copied unchanged, so they still name that rehearsal's paths, port and build run. The release prep Worker type (`panels-worker-release-prep`) reuses them. Its first Ticket adapts them for general use, and later Tickets fix them here.

The method: copy live read-only (`copy_and_sanitize.py`), admit the hosted build (`unpack_and_admit.ts`), launch the copy on a private port (`launch_copy.sh`), time the schema steps and snapshot flow, check readiness and owner sends, load the largest conversations in a browser (`browser_check.mjs`), compare live before and after (`live_snapshot.py`, `compare_live.py`), stop by exact PID (`stop_copy.py`), and write the report (`make_report.py`).

## Settings and scripts added for the 27 Nov release

The scripts no longer hold a fixed commit. Set `CANDIDATE_SHA` (`readiness.py`, `snapshot_flow.py`), `LIVE_SHA` (`live_snapshot.py`) and optionally `UNIT_PREFIX` (`launch_copy.sh`) to full SHAs and a private worker unit prefix. The scripts still refuse the live port 8767.

`ios_probe.mjs` sends the requests of the installed iPhone build, of the next build and of a build below the floor to a private test server. `run_probe_server.mjs` starts `server/test_host.ts` on a fresh database from a checkout, runs a probe against it and stops that server by its PID. Run it once for the live commit and once for the candidate, then compare the two JSON files. Set `INSTALLED_BUILD` and `NEXT_BUILD` for the probe. The test host has no trusted ingress, so owner-only routes such as `/api/notifications/apns/live-activity` answer 400 `agent_forbidden`. That proves that the route exists, not that it works.

`snapshot_flow.py` needs `release.json` in the rehearsal root. Use the `release` object supplied with the authorized copy. `make_report.py` is specific to the 26 Nov rehearsal and was not reused.

## Added for the 28 Nov release (candidate f0182e368)

- `copy_and_sanitize.py` now copies the metrics sidecar read-only and removes the rows that ts_0019 added: Live Activity tokens, the web-push identity and its deliveries, credentials and their requests, and agent launch tokens. Check the list against the schema again when a release adds tables that hold secrets.
- `snapshot_flow.py` sets the attempt record aside after the late check. Without that, the copy reports an update in progress, and the full-page update pause covers every button in the browser pass.
- `prepare_attempt.py` writes a record without `deadline_at`. Live's update records carry one, and the page shows "Updating…" through a dropped connection only while the deadline is in the future. Use `restart_with_deadline.py` with `restart_watch.mjs` to see what an open page shows during the restart. A restart without a deadline shows "Can't reach Panels" at once.
- `browser_check.mjs` prints the cause of each failed target, watches the shell status card, and times the snapshot of each conversation on the page's live socket. `browser_diag.mjs` diagnoses one pane. Playwright is not installed in the checkout: install the locked version from `tests/e2e/package-lock.json` under `TMPDIR` and set `PLAYWRIGHT_FROM`.
- `new_routes_probe.mjs` checks the desktop notification stream's framing and the routes `POST /api/client-events` and `GET /api/connection-records` through `run_probe_server.mjs`. `sidecar_open.mjs` opens a copy of the sidecar with a checkout's `Store`.
- The hosted candidate package comes from a manual dispatch of `typescript-first-install.yml` on staging (`first-install-packages-ubuntu-24.04-<run>`). Owner sends to a copy with no machine are accepted and held, not refused.

## Added for the 29 Nov release (candidate 3fd964b7, then the spike revert)

- `update_from_live.py` updates the copy from a home that runs the live release, in the installer's order: the live release takes the staged snapshot and the catch-up, the candidate runs the schema steps, and the live release checks the snapshot. Start the copy with `launch_copy.sh` on a copy of the live release folder (`cp -a current/.release-<live sha>`), and admit the hosted candidate package with the live release's code: `<live app>/node/bin/node unpack_and_admit.ts <live app>/server ...`.
- `old_page_watch.mjs` keeps a page from the live release open through that update. It shows whether the page reloads onto the candidate's screens.
- `copy_and_sanitize.py` keeps the credential rows, with random secret bytes, and prints their fingerprint. Compare it after the schema steps when a step rebuilds the credentials table.
- `claude_mcp_launch_check.mjs` launches Claude through the candidate's Agent SDK with an MCP server and counts the processes while the session stays open.
- `desktop_compare.py` compares a tested and a published signed desktop ZIP. Only `package.json` (the version) may differ inside `app.asar`.
- `browser_check.mjs` skips WebSocket routes in its retry-frame probe.

## Added for the 30 Nov release (candidate af56fa72c, "Make Panels fast")

- Run each copy home in its own `systemd-run --user --scope -p MemoryMax=8G -p MemorySwapMax=0`, outside the live and executor services, so a memory spike in the copy cannot reach them. Live's staged snapshot step took 22 to 28 s on the copy with or without the cap.
- `attention_timing.ts` times, on a stopped copy, the attention reconcile that a start runs only when dispatch is on, twice, and the kept-attention check over every conversation. A copy runs with dispatch off, so its own starts skip this work. Add the first reconcile to the measured downtime.
- `owner_sends.py` sends one owner message each to the Chief, a Manager and the largest Ticket, as the web app does, and reads each outcome after 5 s and 60 s. On a copy with no machine, "pending" is expected.
- `native_live_probe.mjs` sends the native page chart readings with and without `part`, and opens `/api/live` as builds 15, 16 and 17, with and without a compression offer. Run it through `run_probe_server.mjs` with `PROBE_CHECKOUT` set to the checkout. Its setup writes a page with one chart, so `part` has charts to split.
- `live_updater_paths.py` lists the paths that live's update, lifecycle and Mac runtime code names, and reports which are absent from the candidate tree. Name each absent path: build outputs and runtime state are expected.
- `old_page_watch.mjs` now lists only open sockets. It listed closed ones before, so its list grew on each retry.
- Start long-running Node scripts as a tracked background task with `exec`, so that the recorded PID is the node process and not a wrapper.
- `bc` is not on VPS 1. Time with Python.

## Added for the 1 Dec release (candidate 8a784b2a, then 5e79dc19): live's real installer on a copy

The write-pause proofs need live's real update press, installer, home trial and rollback. `update_from_live.py` re-enacts the installer by hand and cannot show them. These scripts run the real code on a copy. "Harness" below means a folder that holds these scripts. The shim reads it from `harness` in its config.

- **Sandbox.** Use the isolated trial below for every copy unit. The home, machine and installer require `shim/isolation.json`. The user manager expands dollar signs in arguments. Write `$$$$` for the shell PID.
- **Copy-only `systemctl`.** Copy `systemctl_shim.py` to `<copy>/shim/systemctl` and write `<copy>/shim/config.json` (`harness`, `unit`, `update_unit`, `port`, `live_sha`, `machine_policy`, `mach_rev`, `extra_env`). It maps stop and start of the copy unit to `stop_copy.py` and `copy_unit_start.sh`. It serves the server's `enable`, `daemon-reload`, `show` and `restart --no-block` of the copy's `panels-home-update-<hash>.service` by starting the installer in a sandboxed unit. It refuses every other unit and verb, and any argument that names a live unit. Show that with test calls before a real run.
- **Home machine.** Use `enroll_home_machine.py` for a new private credential. Use the actual installed revision and executor build. Supply the candidate executor through the private feed. Check the socket and both leases. The copy lacks agent logins. A refused launch can follow an accepted send.
- **Stop.** `stop_copy.py` takes the unit as a fourth argument and counts only processes in that unit's cgroup. Without it, the installer, which runs the copy's Node, counts as a process that did not stop, and the installer rolls back.
- **Release feed.** The provider hard-codes `https://api.github.com`. On the copy only, replace it in the release's `server/environments/updates/provider.ts` with the feed address, then rewrite the copy's `manifest.json` digest with `redigest_copy.ts` (the launcher refuses a changed tree otherwise). Set `REHEARSAL_LIVE_RELEASE_JSON` to the release record supplied with the copy. `release_publication.py` writes a publication for an admitted `.app-next-<sha>`. `release_feed.py` serves it. Set `REHEARSAL_RELEASE_REPOSITORY` for both scripts to match `PLAN_UPDATE_REPOSITORY` in the copy's `extra_env`.
- **Press and watch.** Press with `POST /api/updates/install {"app_sha"}`. `watch_update.py` records health, `writes_admitted`, `write_pause_reason`, the marker and the record. `press_probe.py` also sends an owner message and an ordinary write during the snapshot and reads the machine's lease time. `old_page_watch.mjs` watches an open page.
- **Refusals before the installer.** Hold `flock` on `<copy>/data/update-installer.lock` during the press, or `chmod 0555 <copy>/data/backups`.
- **Forced failed trial.** Set `machine_policy` to `withhold` on a fresh copy. The candidate starts without its machine and fails its trial after 300 s. The installer restores the database and the old release passes its own trial with the machine.
- **Schema proofs.** `schema_proof.py` before and after. `rerun_step.mjs` runs one step again inside a rolled-back transaction. For a per-Ticket comparison, copy the installer's pre-step backup (`database.sqlite` plus its `-wal` and `-shm`) before you open it.
- **A second update** needs a later package with a pending schema step, or no snapshot is taken. Build it from a scratch branch (candidate plus a rehearsal-only step) with one `typescript-first-install.yml` dispatch. Then delete the branch.
- `page_held_send.mjs` showed that the update pause covers the whole page, so an owner cannot type a held message during it.

## Added for the 2 Dec release (candidate 7bf77bbe6): a real machine update on the copy

- **The machine now updates for real.** Since live `a75fe0366`, the copy machine runs live's supervisor, which installs runtimes under `<copy>/mdata/updates/releases` and reports the runtime's own revision. `MACH_REV` alone no longer makes live treat the home machine as current, so the press was refused with "The release has no package for this home machine". Pass the first-install package's `machine/linux-executor-publication.json` and `machine/panels-linux-executor.tar.gz` to `release_publication.py`. It then writes the real `linux_executor` part and `parts.machines.linux-x86_64`, and bundles the stored `linux-executor.zip` that `release_feed.py` serves. The copy machine then really prefetches and switches to the candidate runtime.
- **Patch both provider URLs** in the copy's release (`sed -i 's#https://api.github.com/repos/#http://127.0.0.1:<feed port>/repos/#g'`): the release list and the asset download. Patch the candidate's provider the same way before a second update, then `redigest_copy.ts` and restart the copy.
- `copy_machine.sh` reads `LIVE_SHA`; the shim passes it from `live_sha` in its config.
- `copy_extra_state.py` copies, as real bytes, the stores that a start or update cleanup deletes (`executor-upload-archive`, `executor-uploads`, `cache/git-mirrors`, `mac-updates`) and every Ticket's `artifacts/` and `logs/`.
- `watch_update.py` ignores the attempt that already ended before it started. Before, an earlier refusal ended the watch at once.
- `release_feed.py` speaks HTTP/1.1. An HTTP/1.0 close-after-body feed crashed a copy home (live code) in Node's undici during a 1 GB asset download.
- The copy verifies a packaged executor child switch in its private machine root. After confirmation, the supervisor can prune old runtimes under that root. The transient copy unit name keeps it out of the installed service trial. The publish workflow's historical machine job verifies the installed unit rewrite and restart.

## Added for the 5 Dec rehearsal

- Keep the copy under the Ticket worktree. The copy, credential and digest helpers allow that worktree while they reject other live paths.
- If the Ticket path exceeds the Unix socket limit, use a unique temporary alias in the user service runtime directory. Keep the actual data in the worktree. Pass the alias database path in `extra_env` as `PLAN_DB_PATH`. Give the machine the matching socket as `REHEARSAL_EXECUTOR_SOCKET` and set `executor_socket` in the shim's config for restarts. Remove the alias after the home and machine stop. Set a valid `PLAN_WORKER_UNIT_PREFIX` in `extra_env` if the copy directory name contains punctuation.
- For the hosted qualification feed with its private CA, set `REHEARSAL_HOME_ENTRYPOINT=panels` in the copy's extra environment. The packaged CLI retains the proxy and CA settings that the normal launcher clears.
- `browser_check.mjs` accepts Manager targets with a title and no conversation ID. It checks their workspace title in the browser.
- `post_update_browser.mjs` checks that an isolated Review skip produces a live change and a versioned queue reread. It then uses browser-local Update responses to check the candidate's confirmation, progress on reopen, and targeted machine retry. Run it after the real copy update. It presses no real second update.
- `verify_publication_assets.py` compares the permanent release ZIPs with audited Actions digests, the installed upgrade inputs, and the Darwin signing transition. It reads downloaded files and makes no GitHub changes. Run it with the release proof directory and an output JSON path.

## Added for the 6 Dec iPhone check

Pass `seed_ios_probe.mjs` as the fourth argument to `run_probe_server.mjs` to seed a remote machine and a fractional usage allowance in the fresh database. Set `PROBE_REMOTE_MACHINE` to that fixture machine's ID to compare its Ticket locale in workspace and navigation. Set `BELOW_FLOOR_BUILD` to the same unsupported build when you test multiple supported builds. Set `PROBE_VIDEO_FILE` to a synthetic video to send bytes through the installed app's upload route.

## Check several iPhone builds on one server

Set `PROBE_NAVIGATION_PROJECTION=8` and `PROBE_COMPATIBILITY_BUILDS=19,20,21`. Set `PROBE_EXPECTED_FLOOR` to the floor expected on that server. Use a supported value for `INSTALLED_BUILD` to exercise the full probe. The matrix checks Review, Ticket reads, approval, owner sends, and the live socket for each build. It checks that an unsupported request creates no decision receipt or send outcome. Build 21 and later choose the decision key from the server's pending proposal.

## Added for the 13 Dec rehearsal

- The browser checks limit page requests and sockets to the private copy and block service workers. The browser target list includes Managers with workspaces and no conversation.
- To keep the executor's directory checks on real paths, bind the copied data directory to a short private directory with `REHEARSAL_EXECUTOR_BIND_PATH`. Point the copy machine's saved socket address and `REHEARSAL_EXECUTOR_SOCKET` at that directory. The bind option also disables the copy machine's external network. Check that the home and machine see the same socket inode.
- On a copy with a failed update attempt, `owner_send_outage.py PORT CANDIDATE CHIEF_CONVERSATION FAILED_ATTEMPT OUTPUT` presses Retry and measures the time to candidate health and the first accepted owner send.

### Private Linux peer for an Apple Silicon executor rehearsal

A Mac Ticket can rehearse the executor against a synthetic Linux home when the Darwin home cannot take the file upload. Use the existing native test composition through `mac_linux_fixture.mjs`.

- Prepare a private fixture root with a migrated database at `data/planner.db` and the synthetic Manager and conversation. The script creates the original Mac credential in that database. Put the test TLS key at `tls-key.pem` and its certificate at `inputs/ca.pem`.
- Use a loopback-only reverse SSH forward from Mac 1 to an available VPS loopback port. Write the HTTPS origin as seen by Mac 1 to `origin` in the fixture root.
- Set `PLAN_DB_PATH` to the fixture database. Use the fixture root as `TMPDIR` and place Unix sockets under a short private path. Set `PLAN_EXECUTOR_ID=test-executor`, `PLAN_TEST_MODE=1`, `PLAN_DISPATCH_ENABLED=false`, and `PLAN_APP_SHA` to the exact candidate. Keep the remaining runtime paths private.
- Run `node scripts/release-prep/mac_linux_fixture.mjs <fixture-root> <VPS-port> <managed-file-root>`. Record the PID from `pid`. The process writes `ready` after the listener opens.
- Send only the fixture certificate and the mode-0600 `inputs/machine-credential.json` to the Mac Ticket. The fixture's HTTPS `GET /__fixture/status` returns the lease and completed upload responses.
- After the Mac check, stop the fixture and SSH forward by their recorded PIDs. Check both listeners and remove the private fixture and its credential.

## 17 Dec rehearsal

On releases that check machine driver support, `seed_ios_probe.mjs` uses that checkout's machine fixture to supply the synthetic Mac's last report. Set `PROBE_REMOTE_MACHINE` to the original Mac fixture ID. A remote machine with no report cannot accept the setup Ticket.

For the first Install press on a private copy, start the update and browser observers first. Run `python3 -I scripts/release-prep/owner_send_outage.py PORT TARGET_SHA CHIEF_CONVERSATION install OUT_JSON` once. The probe makes the press itself. Do not also run `press_probe.py` for that attempt. For Retry, replace `install` with the failed attempt ID. Both paths measure to the first accepted owner send after the target reports ready. The one-second sampling interval and request times limit precision.

For a packaged upgrade, start the private supervisor on the prior installed executor package. Check both the revision and the build ID in its lease against the old publication before pressing Install. A source-only child without a build ID can make retained update reports stale. Set the private machine bind path in the shim as `executor_bind_path` for restarts. Confirm that the home and the sandboxed machine see the same socket inode.

For the bounded Linux cleanup check, copy the workspace machine marker into the private files root after copying Ticket logs and artifacts. Run `python3 -I scripts/release-prep/cache_sample.py prepare COPY_ROOT REPORT` before starting the private machine. Keep REPORT private inside the worktree. Run the same command with `inspect` immediately before Install and again after the first candidate pass. Check counts as well as equality. The sample takes up to four ended checkout-free caches and one control each for active and backlogged work. Inspect reports alongside the lease timestamps from `watch_update.py`. The time between pending and removed reports covers the deletion phase. The first lease to the removed report bounds the full pass when cleanup follows that lease.

The old page observer distinguishes a mounted collapsed pane, a connected socket and an expanded transcript. Report the first connected Chief pane separately from a full open. The next-offer test in `post_update_browser.mjs` substitutes Update status for HTTP and WebSocket reads, preserving the socket sequence. It uses a real Skip on the private Review queue before simulating a later Update.

## First release with saved conversation facts

Before publication, rehearse the upgrade and rollback on an authorized sanitized copy of the previous release.
Keep the copy isolated from the live home.

1. Record event counts, the last sequence and sample pages in Focus and Full.
2. Run the real installer and measure the pause until the home accepts sends.
3. Check the same pages before and after the background build catches up.
4. Check a new send and a late tool result during the build.
5. On a fresh copy, force a failed health trial before acceptance.
6. Check that the installer restores the previous home and its snapshot.
7. Compare the original event counts, sequences and pages on the restored home.

Attach both outcomes and the pause to the release review. A failed or absent rehearsal blocks publication.

## Release copies with recipient recovery

Run the sanitizer before the first private startup. Recipient recovery can resume a delivery even when dispatch is off. Check the sanitized row counts and foreign keys. Keep the copy offline. Reject links that leave the private root before the installer or browser reads copied files.

The browser fixture shows a fictional predecessor until the simulated install completes. Its new screens and target then match the private home. The fixture intercepts the install and machine retry requests. It checks one press, a reload, a machine failure and one targeted retry.

## Isolated Linux trial with saved conversation facts

Use a private network namespace with only loopback up. Record its owner PID and namespace identity.
Keep the feed, browser and probes in that network. Use a fresh private port for each home.
Keep the private feed on loopback. Do not mount the live home in any trial.

1. Put each copy under `.release-checks/<tag>` in the Ticket checkout. Use separate directories for Update and rollback.
   Use a short lowercase tag. Make an empty directory with that tag under the user runtime directory.
   Put the admitted predecessor executor under `.release-checks/pkg/old/mach`. Create a private `tmp` directory in each copy.
2. Write `shim/isolation.json` in each copy. Set `source` to the canonical copy path and `pid` to the namespace owner PID.
   Set `host_namespace` and `namespace` to the host and private network identities from `readlink` on the respective procfs namespace links.
   Set `baseline` to the full installed SHA. Use the runtime alias for the paths inside the trial.
   Reject all links from copied data before launch. Give the harness only to a trusted operator.
3. Use `python3 -I scripts/release-prep/isolated_unit.py COPY probe COMMAND ...` from the host.
   Call the copy's shim from that probe. Check the alias and source directory identities and socket inodes.
   Each service checks the namespace before and after entry. Bubblewrap hides the host home directories.
   Only the harness, trial directory and its own temporary locks are available there.
4. Before startup, run `history_audit.py DATABASE REPORT` on the sanitized seed.
   After each trial, pass the seed report as the third argument. Check every appended event against the probe receipts.
   Use `retained_files.py SEED TRIAL REPORT` before Retry. Check each expiry against the predecessor cleanup time.
   Keep every private report with the copies.
5. Run `turn_pages.py PORT SEED_REPORT OUTPUT old` before the press. Repeat after rollback with the first output as the fourth argument.
   Use `new` and a separate reference for raw and complete reads on the candidate. Inspect differences across projections.
6. For a late result, invoke `app/node/bin/node HARNESS/late_result.mjs PORT SHA` through the isolated probe.
   Wait for write admission. Start before the rebuild ends. The script adds only a fictional conversation without an assignment.
   It uses the real store while the server advances the cursor. It cannot prove live delivery by an agent.
7. For deterministic intermediate reads, copy the sanitized database to `.release-checks/replay/planner.db`.
   Run `schema_timed.mjs` with the sealed candidate, the disposable database, `backup` and an output path.
   Keep the seed untouched. Use `schema_summary.py` for individual times.
   Run `APP/node/bin/node scripts/release-prep/facts_replay.mjs APP SEED_REPORT` on that fresh offline replay.
8. Keep an unskipped item for the Review check. If all items are skipped, reset one skip only on a disposable trial.
   Use a real document for the browser handoff. A synthetic navigation response can prevent the loopback socket from opening.
9. Stop only the recorded trial processes. Check all private ports, units, mounts and paths.
   Remove every copy, replay and private report. Check the protected live state again.
