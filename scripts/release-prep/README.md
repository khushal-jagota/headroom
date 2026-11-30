# Release prep scripts

These are the scripts of the 26 Nov rehearsal of release e40325811 on a copy of live. They are copied unchanged, so they still name that rehearsal's paths, port and build run. The release prep Worker type (`panels-worker-release-prep`) reuses them. Its first Ticket adapts them for general use, and later Tickets fix them here.

The method: copy live read-only (`copy_and_sanitize.py`), admit the hosted build (`unpack_and_admit.ts`), launch the copy on a private port (`launch_copy.sh`), time the schema steps and snapshot flow, check readiness and owner sends, load the largest conversations in a browser (`browser_check.mjs`), compare live before and after (`live_snapshot.py`, `compare_live.py`), stop by exact PID (`stop_copy.py`), and write the report (`make_report.py`).

## Settings and scripts added for the 27 Nov release

The scripts no longer hold a fixed commit. Set `CANDIDATE_SHA` (`readiness.py`, `snapshot_flow.py`), `LIVE_SHA` (`live_snapshot.py`) and optionally `UNIT_PREFIX` (`launch_copy.sh`) to full SHAs and a private worker unit prefix. The scripts still refuse the live port 8767.

`ios_probe.mjs` sends the requests of the installed iPhone build, of the next build and of a build below the floor to a private test server. `run_probe_server.mjs` starts `server/test_host.ts` on a fresh database from a checkout, runs a probe against it and stops that server by its PID. Run it once for the live commit and once for the candidate, then compare the two JSON files. Set `INSTALLED_BUILD` and `NEXT_BUILD` for the probe. The test host has no trusted ingress, so owner-only routes such as `/api/notifications/apns/live-activity` answer 400 `agent_forbidden`. That proves that the route exists, not that it works.

Still missing: `snapshot_flow.py` needs a `release.json` in the rehearsal root. Copy the `release` object from the live `update-attempt.json` (read only). `make_report.py` is specific to the 26 Nov rehearsal and was not reused.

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
