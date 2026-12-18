"""Copy live read-only (SQLite online backup + conversation files), then make the copy harmless.
Usage: python3 -I copy_and_sanitize.py REHEARSAL_ROOT EVIDENCE_JSON"""
import hashlib, json, os, shutil, sqlite3, sys, time

LIVE = "/home/vps/Deployments/Panels/current/data"
root, evidence = sys.argv[1], sys.argv[2]
data = os.path.join(root, "data")
# Never reopen an existing database or use a destination elsewhere in the live home.
target = os.path.realpath(data)
worktree = os.path.realpath(os.path.join(os.path.dirname(__file__), "../.."))
live = os.path.realpath(LIVE)
if os.path.commonpath([target, live]) == live and not target.startswith(worktree + os.sep):
    raise ValueError("The rehearsal needs a private destination")
os.makedirs(data, mode=0o700)
copy = os.path.join(data, "planner.db")

started = time.perf_counter()
src = sqlite3.connect(f"file:{LIVE}/planner.db?mode=ro", uri=True)
dst = sqlite3.connect(copy)
src.backup(dst)
src.close()
backup_seconds = time.perf_counter() - started

started = time.perf_counter()
shutil.copytree(f"{LIVE}/files/conversations", os.path.join(data, "files", "conversations"), symlinks=True)
files_seconds = time.perf_counter() - started

# Metrics sidecar: copied read-only too, so the candidate's CREATE TABLE IF NOT EXISTS runs on a real existing sidecar.
started = time.perf_counter()
side_src = sqlite3.connect(f"file:{LIVE}/planner.db.vps-metrics.sqlite3?mode=ro", uri=True)
side_dst = sqlite3.connect(copy + ".vps-metrics.sqlite3")
side_src.backup(side_dst)
side_src.close()
sidecar_tables = [r[0] for r in side_dst.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
side_dst.close()
sidecar_seconds = time.perf_counter() - started

# Recipient recovery starts even with agent dispatch off. No old command or
# held prompt can be eligible for delivery when the private home first opens.
SANITIZE = [
    ("recipient_delivery_commands", "DELETE FROM recipient_delivery_commands"),
    ("recipient_deliveries", "DELETE FROM recipient_deliveries"),
    ("conversation_held_prompts", "DELETE FROM conversation_held_prompts"),
    ("conversation_native_timer_slots", "DELETE FROM conversation_native_timer_slots"),
    ("executor_commands", "DELETE FROM executor_commands"),
    ("executor_child_assignments", "DELETE FROM executor_child_assignments"),
    ("machine_runs", "DELETE FROM machine_runs"),
    ("measure_sources", "UPDATE measure_sources SET enabled=0 WHERE enabled=1"),
    ("dangerous_mode", "UPDATE dangerous_mode SET enabled=0 WHERE enabled=1"),
    ("notification_live_activity_events", "DELETE FROM notification_live_activity_events"),
    ("conversation_child_custody", "DELETE FROM conversation_child_custody"),
    ("conversation_background_tasks", "DELETE FROM conversation_background_tasks"),
    ("notification_push_subscriptions", "DELETE FROM notification_push_subscriptions"),
    ("notification_apns_deliveries", "DELETE FROM notification_apns_deliveries"),
    ("notification_live_activities", "DELETE FROM notification_live_activities"),
    ("notification_deliveries", "DELETE FROM notification_deliveries"),
    ("notification_web_push_identity", "DELETE FROM notification_web_push_identity"),
    ("notification_apns_devices", "DELETE FROM notification_apns_devices"),
    # Keep the credential rows so a schema step that rebuilds the table can be checked row by row.
    # Their secret bytes are replaced by random bytes of the same length, and the copy has no key.
    ("credentials", "UPDATE credentials SET ciphertext=randomblob(length(ciphertext)), nonce=randomblob(length(nonce)), encryption_context=randomblob(length(encryption_context))"),
    ("credential_request_delivery_attempts", "DELETE FROM credential_request_delivery_attempts"),
    ("credential_requests", "DELETE FROM credential_requests"),
    ("agent_launch_tokens", "DELETE FROM agent_launch_tokens"),
    ("machine_executor_credentials", "DELETE FROM machine_executor_credentials"),
    ("deploy_interruption_deliveries", "DELETE FROM deploy_interruption_deliveries"),
    ("deploy_interruptions_closed", "UPDATE deploy_interruptions SET recovery_state='closed' WHERE recovery_state='awaiting_action'"),
]
# Schema step ts_0025 renamed mac_executor_presence. The live copy has whichever name its release used.
presence = "machine_presence" if dst.execute(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='machine_presence'").fetchone() else "mac_executor_presence"
SANITIZE.append((presence, f"DELETE FROM {presence}"))
removed = {}
with dst:
    for name, sql in SANITIZE:
        removed[name] = dst.execute(sql).rowcount
credential_rows = dst.execute(
    "SELECT id,scheme,name,auth_kind,encryption_version,hex(encryption_context),hex(nonce),hex(ciphertext),revision,created_at,updated_at FROM credentials ORDER BY id").fetchall()
credential_fingerprint = hashlib.sha256(json.dumps(credential_rows).encode()).hexdigest()
fk = dst.execute("PRAGMA foreign_key_check").fetchall()
schema = dst.execute("SELECT version_num FROM alembic_version").fetchall()
if fk:
    raise RuntimeError("The sanitized copy has foreign key violations")
dst.execute("PRAGMA wal_checkpoint(TRUNCATE)")
dst.close()

out = {
    "backup_seconds": backup_seconds,
    "conversation_files_seconds": files_seconds,
    "database_bytes": os.path.getsize(copy),
    "sidecar_seconds": sidecar_seconds,
    "sidecar_bytes": os.path.getsize(copy + ".vps-metrics.sqlite3"),
    "sidecar_tables_before": sidecar_tables,
    "sanitized_rows": removed,
    "credential_rows": len(credential_rows),
    "credential_fingerprint": credential_fingerprint,
    "foreign_key_violations": len(fk),
    "schema_before": [r[0] for r in schema],
}
json.dump(out, open(evidence, "w"), indent=1)
print(json.dumps(out, indent=1))
