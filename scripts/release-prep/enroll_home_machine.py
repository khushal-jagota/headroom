"""Enroll a fresh copy-only credential for the home machine in the COPY database only.
Usage: python3 -I enroll.py R"""
import base64, hashlib, json, os, secrets, sqlite3, sys, time
R = sys.argv[1]
db = f"{R}/data/planner.db"
target = os.path.realpath(db)
worktree = os.path.realpath(os.path.join(os.path.dirname(__file__), "../.."))
assert not target.startswith("/home/vps/Deployments/") or target.startswith(worktree + os.sep), db
HOME = "75a49e78-97de-4e28-8dc5-79646761c46f"
cred = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("=")
assert len(cred) == 43
os.makedirs(f"{R}/mdata", mode=0o700, exist_ok=True)
p = f"{R}/mdata/machine-credential.json"
fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.write(fd, (json.dumps({"credential": cred}) + "\n").encode()); os.close(fd)
now = int(time.time() * 1000)
c = sqlite3.connect(db)
with c:
    c.execute("INSERT INTO machine_executor_credentials(machine_id,platform) VALUES(?,?) ON CONFLICT(machine_id) DO NOTHING", (HOME, "linux"))
    c.execute("UPDATE machine_executor_credentials SET credential_sha256=?,issued_at_ms=?,issued_incarnation=NULL,legacy_closed_at_ms=COALESCE(legacy_closed_at_ms,?),pending_credential=NULL WHERE machine_id=?",
              (hashlib.sha256(cred.encode()).hexdigest(), now, now, HOME))
rows = c.execute("SELECT machine_id,platform,issued_at_ms FROM machine_executor_credentials").fetchall()
print(json.dumps({"rows": rows, "credential_fingerprint": hashlib.sha256(cred.encode()).hexdigest()[:12]}))
