"""Time owner send admission around Install or Retry on a private rehearsal home.

Usage: owner_send_outage.py PORT SHA CONVERSATION (install|FAILED_ATTEMPT_ID) OUTPUT
"""
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path


port, candidate, conversation, failed_attempt, output = sys.argv[1:]
if not re.fullmatch(r"[1-9][0-9]{0,4}", port) or int(port) > 65535 or port == "8767":
    raise ValueError("Expected the private rehearsal port")
if not re.fullmatch(r"[a-f0-9]{40}", candidate):
    raise ValueError("Expected a full candidate SHA")
base = f"http://127.0.0.1:{port}"
client = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def call(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(
        base + path, data=data, method=method, headers={"Content-Type": "application/json"}
    )
    try:
        with client.open(request, timeout=4) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, {}
    except (OSError, ValueError):
        return None, {}


def owner_send(message_id):
    return call(
        "POST",
        "/api/chief/conversation/send",
        {
            "conversation_id": conversation,
            "content": [{"piece": "text", "text": "Release rehearsal timing check. Ignore."}],
            "sender_label": "Release rehearsal",
            "mode": "queue",
            "sender_message_id": message_id,
            "sent_at_unix_milliseconds": int(time.time() * 1000),
        },
    )


def accepted(status, reply):
    return status == 200 and reply.get("fate") in {"accepted", "queued", "sent", "steered"}


baseline_code, baseline = owner_send(str(uuid.uuid4()))
assert accepted(baseline_code, baseline), (baseline_code, baseline)

install = failed_attempt == "install"
path = (
    "/api/updates/install" if install
    else "/api/updates/attempts/" + urllib.parse.quote(failed_attempt, safe="") + "/retry"
)
pressed_at = time.time()
start = time.monotonic()
code, reply = call("POST", path, {"app_sha": candidate} if install else None)
assert code == 200, (code, reply)
attempt = reply["attempt"]["attempt_id"]
assert attempt != failed_attempt
assert reply["attempt"]["to_sha"] == candidate

probe_id = str(uuid.uuid4())
ready_seconds = None
recovered_seconds = None
timeline = []
while time.monotonic() - start < 1200:
    health_code, health = call("GET", f"/api/health?expected_sha={candidate}")
    candidate_ready = (
        health_code == 200 and health.get("ready") is True and health.get("app_sha") == candidate
    )
    if candidate_ready and ready_seconds is None:
        ready_seconds = time.monotonic() - start
    send_code, send = owner_send(probe_id)
    elapsed = time.monotonic() - start
    # Avoid reusing a receipt if the retained server briefly accepts the request.
    if not candidate_ready and accepted(send_code, send):
        probe_id = str(uuid.uuid4())
    timeline.append(
        {"seconds": elapsed, "candidate_ready": candidate_ready, "owner_send_http": send_code}
    )
    if candidate_ready and accepted(send_code, send):
        recovered_seconds = elapsed
        break
    time.sleep(1)

result = {
    "candidate": candidate,
    "install_attempt" if install else "retry_attempt": attempt,
    "install_pressed_at" if install else "retry_pressed_at": pressed_at,
    "candidate_health_seconds": ready_seconds,
    "owner_send_outage_seconds": recovered_seconds,
    "poll_interval_seconds": 1,
    "timeline": timeline,
}
Path(output).write_text(json.dumps(result, indent=2) + "\n")
assert recovered_seconds is not None, "Owner send did not recover on the candidate"
print(f"Owner send recovered in {recovered_seconds:.1f} seconds.")
