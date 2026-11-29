"""Update the COPY from a home that runs the live release to the candidate, in the order the real
installer runs it (server/environments/updates/installer/commands.ts):
  1. an attempt record in state 'installing' with a deadline, as live's update records carry
  2. serving live home: the LIVE release's snapshot_stage_main.ts (staged copy)
  3. stop the live home by its recorded PID (stop_copy.py)
  4. the LIVE release's snapshot_main.ts with the staged copy (catch-up)
  5. the CANDIDATE's schema_step_main.ts with 'backup', timed per statement (schema_timed.mjs)
  6. start the candidate home (launch_copy.sh) and wait for ready health
  7. the LIVE release's snapshot_verify_main.ts (late check and retention): the release that took
     the snapshot also checks it
  8. mark the attempt 'done', as a finished update does, so an open page can see the new release
Downtime is stop start to ready health. Wall-clock times line up with old_page_watch.mjs.
Usage: LIVE_SHA=<sha> CANDIDATE_SHA=<sha> [UNIT_PREFIX=...] python3 -I update_from_live.py \
  REHEARSAL_ROOT LIVE_APP CANDIDATE_APP PORT SCRIPTS_DIR EVIDENCE_DIR"""
import datetime, json, os, subprocess, sys, time, urllib.request
root, live_app, cand_app, port, scripts, evidence = sys.argv[1:7]
assert port != "8767"
LIVE, CAND = os.environ["LIVE_SHA"], os.environ["CANDIDATE_SHA"]
data, db, backups = f"{root}/data", f"{root}/data/planner.db", f"{root}/data/backups"
live_node, live_upd = f"{live_app}/node/bin/node", f"{live_app}/server/environments/updates"
cand_node = f"{cand_app}/node/bin/node"
ATTEMPT = "rehearsal-update-from-live"
env = {"PATH": "/usr/bin:/bin", "HOME": f"{root}/home", "TMPDIR": f"{root}/tmp", "LANG": "C.UTF-8"}
record_path = f"{data}/update-attempt.json"
now = lambda: datetime.datetime.now(datetime.timezone.utc).isoformat()

def timed(argv):
    started = time.perf_counter()
    p = subprocess.run(argv, capture_output=True, text=True, env=env)
    return {"argv": [a.replace(root, "$R") for a in argv], "exit": p.returncode, "seconds": time.perf_counter() - started,
            "stdout": p.stdout[-2000:], "stderr": p.stderr[-4000:]}

def ready(sha, timeout=600):
    started = time.perf_counter()
    while time.perf_counter() - started < timeout:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health?expected_sha={sha}", timeout=5) as r:
                if json.load(r).get("ready"):
                    return time.perf_counter() - started
        except Exception:
            pass
        time.sleep(0.25)
    return None

def update_record(**fields):
    r = json.load(open(record_path))
    r.update(fields)
    r["updated_at"] = now()
    json.dump(r, open(record_path, "w"), indent=1)

steps, wall = {}, {}
subprocess.run(["python3", "-I", f"{scripts}/prepare_attempt.py", data, ATTEMPT, LIVE, CAND, f"{root}/release.json"], check=True, env=env, capture_output=True)
update_record(deadline_at=(datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=15)).isoformat())
wall["record_written"] = time.time()
steps["stage"] = timed([live_node, f"{live_upd}/snapshot_stage_main.ts", db, backups])
staged = steps["stage"]["stdout"].strip()
update_record(staged_snapshot=staged, snapshot_seconds={"staged_copy": steps["stage"]["seconds"]})
time.sleep(15)  # let the open page read the update state
wall["stop_start"] = time.time()
steps["stop"] = json.loads(subprocess.run(["python3", "-I", f"{scripts}/stop_copy.py", root, port, f"{evidence}/stop-live-home.json"],
                                          capture_output=True, text=True, check=True).stdout)
wall["stopped"] = time.time()
steps["catch_up"] = timed([live_node, f"{live_upd}/snapshot_main.ts", db, backups, LIVE, data, ATTEMPT, staged])
wall["catch_up_done"] = time.time()
schema_events = f"{evidence}/schema-events.json"
steps["schema"] = timed([cand_node, f"{scripts}/schema_timed.mjs", cand_app, db, "backup", schema_events])
wall["schema_done"] = time.time()
subprocess.run([f"{scripts}/launch_copy.sh", root, cand_app, port], check=True, capture_output=True)
wall["relaunch"] = time.time()
steps["restart_ready_seconds"] = ready(CAND)
wall["ready"] = time.time()
snapshot = json.load(open(record_path)).get("backup")
steps["late_check_and_retention"] = timed([live_node, f"{live_upd}/snapshot_verify_main.ts", snapshot, backups, db, data, ATTEMPT]) if snapshot else {"skipped": "no backup in the record"}
wall["verify_done"] = time.time()
update_record(state="done")
wall["record_done"] = time.time()
out = {"wall": wall, "downtime_seconds": wall["ready"] - wall["stop_start"], "steps": steps,
       "attempt_record": json.load(open(record_path)), "backups_after": sorted(os.listdir(backups))}
text = json.dumps(out, indent=1).replace(root, "$R")
open(f"{evidence}/update-from-live.json", "w").write(text)
print(text)
