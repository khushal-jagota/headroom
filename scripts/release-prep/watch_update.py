"""Poll the COPY every 0.25 s through an update: health for the target SHA, /api/updates, the marker,
the attempt record. Record only changes. Ends when the attempt is done or failed, the marker is gone and
TIMEOUT passes after that settle (to see the reopen), or at the overall limit.
Usage: python3 -I watch_update.py PORT R TARGET_SHA OUT_JSON [LIMIT_S]"""
import json, os, sys, time, urllib.request, urllib.error
port, R, target, out = sys.argv[1:5]; limit = float(sys.argv[5]) if len(sys.argv) > 5 else 1500
assert port != "8767"
def get(path):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=3) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try: return e.code, json.loads(e.read() or b"null")
        except Exception: return e.code, None
    except Exception as e:
        return None, type(e).__name__
tl, last, settled, t0 = [], None, None, time.time()
# An attempt that already ended before the watch started (an earlier refusal) must not end the watch.
try: initial = json.load(open(f"{R}/data/update-attempt.json")).get("attempt_id")
except Exception: initial = None
while time.time() - t0 < limit:
    hc, hb = get(f"/api/health?expected_sha={target}")
    uc, ub = get("/api/updates")
    rec = None
    try: rec = json.load(open(f"{R}/data/update-attempt.json"))
    except Exception: pass
    s = {"health": hc, "health_body": hb if not isinstance(hb, dict) else {k: hb.get(k) for k in ("ready", "app_sha", "prepared_attempt_id", "error", "detail")},
         "updates": uc, "app_sha": ub.get("app_sha") if isinstance(ub, dict) else None,
         "writes_admitted": ub.get("writes_admitted") if isinstance(ub, dict) else None,
         "write_pause_reason": ub.get("write_pause_reason") if isinstance(ub, dict) else None,
         "attempt_state": (ub.get("attempt") or {}).get("state") if isinstance(ub, dict) else None,
         "marker": os.path.exists(f"{R}/data/update-barrier.json"),
         "record_state": rec and rec.get("state"), "record_steps": rec and sorted((rec.get("steps") or {}).keys()),
         "app_link": os.readlink(f"{R}/app")}
    k = json.dumps(s, sort_keys=True)
    if k != last:
        tl.append({"t": time.time(), **s}); last = k
    if rec and rec.get("attempt_id") not in ("none", initial) and rec.get("state") in ("done", "failed") and not s["marker"] and s["writes_admitted"] is True:
        settled = settled or time.time()
        if time.time() - settled > 20: break
    time.sleep(0.25)
json.dump({"timeline": tl, "record": rec}, open(out, "w"), indent=1)
print(len(tl), "changes; final", json.dumps(tl[-1])[:600])
