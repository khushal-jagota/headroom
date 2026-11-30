"""Send one owner message each to the Chief, the first Manager and the largest Ticket on the COPY, as
the web app sends it (web/src/lib/conversation/ownerSend.ts), and read each outcome after 5 s and 60 s.
A copy with no joined machine accepts the sends and holds them: "pending" is the expected outcome.
Usage: python3 -I owner_sends.py PORT TARGETS_JSONL OUT_JSON"""
import json, sys, time, urllib.error, urllib.parse, urllib.request, uuid
port, targets_file, out = sys.argv[1:4]
assert port != "8767", "never the live port"
base = f"http://127.0.0.1:{port}"
targets = [json.loads(line) for line in open(targets_file) if line.strip()]
pick = [next(t for t in targets if t["kind"] == k) for k in ("chief", "manager", "ticket")]

def call(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(base + path, data=data, method=method,
                                     headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=30) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:500]

def path(t):
    if t["kind"] == "chief":
        return "/api/chief/conversation/send"
    return f"/api/{'managers' if t['kind'] == 'manager' else 'tickets'}/{urllib.parse.quote(t['id'])}/conversation/send"

results = []
for t in pick:
    message_id = str(uuid.uuid4())
    body = {"conversation_id": t["conversation_id"], "content": [{"piece": "text", "text": "Release rehearsal check. Ignore."}],
            "sender_label": "Release rehearsal", "mode": "queue", "sender_message_id": message_id,
            "sent_at_unix_milliseconds": int(time.time() * 1000)}
    started = time.perf_counter()
    status, answer = call("POST", path(t), body)
    results.append({**t, "message_id": message_id, "http": status, "answer": answer,
                    "answer_seconds": time.perf_counter() - started})
query = lambda t: urllib.parse.urlencode({"owner_kind": t["kind"], "owner_id": t["id"]})
for wait, key in ((5, "outcome_after_5s"), (55, "outcome_after_60s")):
    time.sleep(wait)
    for r in results:
        status, body = call("GET", f"/api/conversation/owner-sends/{r['message_id']}?{query(r)}")
        r[key] = {"http": status, "body": body}
json.dump(results, open(out, "w"), indent=1)
for r in results:
    print(r["kind"], r["http"], round(r["answer_seconds"], 3), (r["answer"] or {}).get("fate") if isinstance(r["answer"], dict) else r["answer"],
          r["outcome_after_60s"]["body"])
