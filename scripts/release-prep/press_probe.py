"""Press the update on the COPY and probe the window before the installer: status, an owner send,
an ordinary write, and the machine's lease time, every 0.5 s until the marker appears.
Usage: python3 -I press_probe.py PORT R TARGET_SHA CHIEF_CONVERSATION OUT_JSON"""
import glob, json, os, sqlite3, sys, time, urllib.request, urllib.error, uuid
port, R, sha, conv, out = sys.argv[1:6]
assert port != "8767"
base = f"http://127.0.0.1:{port}"
def call(method, path, body=None):
    req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), method=method, headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return r.status, r.headers.get("X-Panels-Write-Admitted"), json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        b = e.read()
        try: b = json.loads(b)
        except Exception: b = b[:200].decode(errors="replace")
        return e.code, e.headers.get("X-Panels-Write-Admitted"), b
def lease():
    try:
        c = sqlite3.connect(f"file:{R}/data/planner.db?mode=ro", uri=True, timeout=2)
        v = c.execute("SELECT max(last_lease_at_ms) FROM machine_presence").fetchone()[0]; c.close(); return v
    except Exception as e: return str(e)[:60]
tl = []; t0 = time.time()
tl.append({"t": 0, "lease": lease()})
code, adm, body = call("POST", "/api/updates/install", {"app_sha": sha})
tl.append({"t": round(time.time() - t0, 2), "press": code, "attempt": (body or {}).get("attempt", {}).get("state") if isinstance(body, dict) else body})
sent = False
while time.time() - t0 < 600 and not os.path.exists(f"{R}/data/update-barrier.json"):
    c1, a1, u = call("GET", "/api/updates")
    staged = bool(glob.glob(f"{R}/data/backups/.backup-staged-*"))
    e = {"t": round(time.time() - t0, 2), "writes_admitted": u.get("writes_admitted") if isinstance(u, dict) else None, "reason": u.get("write_pause_reason") if isinstance(u, dict) else None,
         "attempt": ((u or {}).get("attempt") or {}).get("state") if isinstance(u, dict) else None, "staged_dir": staged,
         "staged_snapshot": ((u or {}).get("attempt") or {}).get("staged_snapshot") if isinstance(u, dict) else None, "lease": lease()}
    if staged and not sent:
        mid = str(uuid.uuid4())
        e["owner_send"] = call("POST", "/api/chief/conversation/send", {"conversation_id": conv, "content": [{"piece": "text", "text": "Rehearsal send during snapshot. Ignore."}], "sender_label": "Release rehearsal", "mode": "queue", "sender_message_id": mid, "sent_at_unix_milliseconds": int(time.time() * 1000)})[:2]
        e["ordinary_write"] = call("POST", "/api/client-events", {"events": []})[:2]
        sent = True
    tl.append(e)
    time.sleep(0.5)
tl.append({"t": round(time.time() - t0, 2), "marker": os.path.exists(f"{R}/data/update-barrier.json"), "lease": lease()})
json.dump(tl, open(out, "w"), indent=1)
seen = set()
for e in tl:
    k = json.dumps({x: y for x, y in e.items() if x not in ("t", "lease")})
    if k not in seen: seen.add(k); print(json.dumps(e)[:400])
