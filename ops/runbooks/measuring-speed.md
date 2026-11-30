# Measuring how fast Panels is

The scripts in `scripts/measure/` repeat the measurements of the "Find why Panels feels slow" work. They are measurement tools. They are not tests and they do not run in any test suite. A Ticket that changes speed runs them on a scratch server before and after the change, and compares.

## Set up once per machine

```bash
cd scripts/measure && npm ci          # Playwright 1.65.1, the version that tests/e2e pins
```

Browser scripts use Playwright's headless shell only. They open no window and never script the macOS interface. If a machine has another Playwright install, set `PANELS_PLAYWRIGHT=<folder of that playwright>` to use it. Node 22 or later runs everything (it runs `.ts` directly).

## Pick the server

| Setting | Meaning |
|---|---|
| `PANELS_URL` | Server to measure. Default: live. A scratch server is `http://127.0.0.1:<port>`. |
| `MEASURE_DIR` | Folder for inputs and results. Default: `$TMPDIR/panels-measure`. |
| `PANELS_ALLOW_WRITES=1` | Lets the browser harness send writes. Refused unless the server is on 127.0.0.1. |

**The guard.** `lib.cjs` blocks every request that is not a GET and counts it (`blocked` in the output). Opening a conversation sends a "mark as read" write. Without the guard, a run against live marks real messages as read. The guard is on unless the two settings above allow writes on a local server. All other scripts send GET only.

**A scratch server** serves a checkout's code on a copy of the live database, on VPS 1:

```bash
scripts/measure/scratch_server.sh start $TMPDIR/scratch 8811 [checkout]   # prints the PID. Startup takes about a minute.
PANELS_URL=http://127.0.0.1:8811 node scripts/measure/probe.cjs
scripts/measure/scratch_server.sh stop $TMPDIR/scratch                    # stops the recorded PID only
rm -rf $TMPDIR/scratch                                                    # delete the copy
```

What `start` does, in order:

1. Refuses port 8767 and any port that is already listening. It refuses a root that exists.
2. Copies live read-only (SQLite online backup, conversation files), then removes credentials, tokens and delivery rows from the copy.
3. Runs the checkout's schema steps on the copy (`schema_step_main.ts ... backup`). A copy that is behind the branch moves to the branch's schema before the server starts. The result is in `<root>/schema-steps.json`.
4. Starts the server under `env -i`. It gets only `PATH`, a scratch `HOME` and `TMPDIR`, and the `PLAN_*` paths and port inside the scratch root. Nothing from your shell passes through. This holds in a Worker or agent shell that has `PLAN_APP_ROOT`, `PLAN_SERVER_URL`, `PLAN_EXECUTOR_*` or `PLAN_LAUNCH_TOKEN` set. The server then serves the checkout, not the released bundle, and `/api/meta` shows `app_sha: null`.

Never use port 8767 (live). A scratch server on a copy has the same data size as live, but not the same load, so compare before and after on the same server, not scratch against live.

## Which script measures which cause

Cause numbers are those of the evidence page ([`root-cause.html`](/files/tickets/t_jyj7e05s/artifacts/root-cause.html)) and the fix page.

| Script | What it measures | Run | Live result on 30 Nov |
|---|---|---|---|
| `probe.cjs [count] [out]`, then `pstat.cjs out` | The server stops: `GET /api/meta` every 250 ms. p99 and count of waits over 1 s. | `node probe.cjs 480` | Stalls of 1.2 to 1.5 s with an open Chief page |
| `blocktest.cjs <path> [reps]` | Whether one read blocks others: a tiny read sent while the target runs. | `node blocktest.cjs /api/chief/page/readings 8` | Chief charts 1.8 to 2.4 s, tiny read delayed as long |
| `intrinsic.cjs` (needs `urls.cjs` first) | The time of each read alone, in order of server time. | `node urls.cjs && node intrinsic.cjs` | `/api/machines` about 120 ms |
| `s4.cjs <hash> <secs> <out>` | What an idle page reads again: counts each read, and the charts reads. | `node s4.cjs '#/chief' 45 out.json` | 4 charts reads in 45 s |
| `s2.cjs <out> [loops] [trace]` (`MODE=nav\|quick\|conv`), then `agg.cjs out…` | Click to content: time of each click, requests, long tasks, the socket traffic. `tr.cjs` sums a trace. | `node s2.cjs nav.json 3`, `node agg.cjs nav.json` | Chief click finishes in 3.3 s (37 reads, 13 MB); a Manager click in about 0.25 s |
| `wsreplay.cjs` | Delivery time of snapshots on the live socket, back to back and after 3 s idle. Needs `capture.cjs` first. | `node capture.cjs && node wsreplay.cjs` | 10 to 25 ms, with rare 150 to 1,100 ms |
| `bench.mjs` (`N`, `COUNT=1`), `bench2.mjs` | The chart computation alone, replayed from a saved answer: no server. `bench2` reuses the time zone formatter, to show what the helper costs. | `N=3 node bench.mjs` | 40 charts, 4,494,149 bytes, 2.1 to 2.4 s; `bench2` about 0.2 s |
| `eq.mjs [checkout]` | The replay gives the same charts as live, character for character. Run it with the changed code. | `node eq.mjs ../..` | 40 of 40 identical |
| `journal.cjs`, `journal2.cjs [slow.log]` | The server's `slow_task` journal: charts reads and stalls per hour; other slow tasks apart from the charts read. VPS 1 only. | see below | 696 charts reads in 24 h |

`bench.mjs` and `eq.mjs` import the chart code of the checkout that holds the scripts. Set `PANELS_CHECKOUT=<folder>` to replay another checkout, for example the commit before a fix.

Journal input, on VPS 1 (the Mac has no journal):

```bash
journalctl --user -u panels-live.service --since -24h --no-pager -o short-iso | grep slow_task > $MEASURE_DIR/slow.log
```

`capture.cjs` saves `chiefpage.json`, `readings.json` and `wsframes.json` from the target. Run it again after a fix that changes the charts answer. `urls.cjs` saves `urls.json`.

## Notes

- Run browser scripts from VPS 1 or from Mac 1 (over ssh, headless). The Mac round trip adds about 40 ms to every read. Compare runs from the same machine.
- Numbers depend on host load. Each script prints or saves the load average. Repeat a run that was taken under unusual load.
- Do not add these scripts to the test suites.
