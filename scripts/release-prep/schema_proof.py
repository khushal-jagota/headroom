"""Read-only facts of the COPY database for the ts_0023..ts_0027 proofs. Usage: python3 -I schema_proof.py DB OUT_JSON"""
import hashlib, json, sqlite3, sys
db, out = sys.argv[1:3]
assert not db.startswith("/home/vps/Deployments/")
c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
q = lambda s, *a: c.execute(s, a).fetchall()
tables = {r[0] for r in q("SELECT name FROM sqlite_master WHERE type='table'")}
cols = lambda t: [r[1] for r in q(f"PRAGMA table_info({t})")] if t in tables else None
h = lambda rows: hashlib.sha256(json.dumps(rows, default=str).encode()).hexdigest()
f = {"revision": q("SELECT version_num FROM alembic_version")[0][0]}
# ts_0023
dcol = "travel_state" if "travel_state" in (cols("ticket_decision_messages") or []) else "delivery_status"
f["decision_rows"] = q("SELECT count(*) FROM ticket_decision_messages")[0][0]
f["decision_by_state"] = dict(q(f"SELECT {dcol},count(*) FROM ticket_decision_messages GROUP BY 1"))
f["decision_done_ticket_by_state"] = dict(q(f"SELECT m.{dcol},count(*) FROM ticket_decision_messages m JOIN tickets t ON t.id=m.ticket_id WHERE t.stage='done' GROUP BY 1"))
f["decision_per_id"] = h(q(f"SELECT decision_id,{dcol} FROM ticket_decision_messages ORDER BY decision_id"))
f["decision_ids"] = h(q("SELECT decision_id FROM ticket_decision_messages ORDER BY decision_id"))
if dcol == "delivery_status":
    f["decision_inflight_ledger"] = q("""SELECT m.delivery_status, (SELECT r.state FROM recipient_deliveries r WHERE r.submission_id=m.conversation_id||':'||CASE WHEN instr(m.sender_message_id,'|decision|')>0 THEN substr(m.sender_message_id,1,instr(m.sender_message_id,'|decision|')-1) ELSE m.sender_message_id END) s, count(*) FROM ticket_decision_messages m JOIN tickets t ON t.id=m.ticket_id WHERE t.stage!='done' AND m.delivery_status IN ('sending','queued','uncertain') GROUP BY 1,2""")
    f["decision_expected_per_id"] = h(q("""SELECT m.decision_id, CASE WHEN t.stage='done' OR m.delivery_status='closed' THEN 'closed' WHEN m.delivery_status='delivered' THEN 'sent'
      WHEN m.delivery_status IN ('sending','queued','uncertain') AND (SELECT r.state FROM recipient_deliveries r WHERE r.submission_id=m.conversation_id||':'||CASE WHEN instr(m.sender_message_id,'|decision|')>0 THEN substr(m.sender_message_id,1,instr(m.sender_message_id,'|decision|')-1) ELSE m.sender_message_id END) IN ('refused','discarded') THEN 'waiting'
      WHEN m.delivery_status IN ('sending','queued','uncertain') THEN 'sent' ELSE 'waiting' END FROM ticket_decision_messages m JOIN tickets t ON t.id=m.ticket_id ORDER BY m.decision_id"""))
f["decision_open_index"] = bool(q("SELECT 1 FROM sqlite_master WHERE type='index' AND name='ticket_decision_messages_open'"))
if "worker_step_claim" in cols("tickets"):
    f["done_claims"] = dict(q("SELECT worker_step_claim,count(*) FROM tickets WHERE stage='done' GROUP BY 1"))
    f["unfinished_claims"] = h(q("SELECT id,worker_step_claim,worker_step_claim_revision FROM tickets WHERE stage!='done' ORDER BY id"))
# ts_0024
f["backend_snapshot_columns"] = cols("machine_backend_snapshots")
f["backend_snapshot_rows"] = q("SELECT count(*) FROM machine_backend_snapshots")[0][0]
# ts_0025
for t in ("mac_executor_presence", "machine_presence", "mac_runs", "machine_runs", "mac_inbox_positions", "machine_inbox_positions"):
    f[f"rows_{t}"] = q(f"SELECT count(*) FROM {t}")[0][0] if t in tables else None
f["ticket_locales"] = dict(q("SELECT locale,count(*) FROM tickets GROUP BY 1"))
f["stall_kinds"] = dict(q("SELECT kind,count(*) FROM stall_findings GROUP BY 1"))
f["legacy_machine_trigger"] = bool(q("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='tickets_legacy_machine'"))
# ts_0026
f["typed_tickets_null_model"] = q("SELECT count(*) FROM tickets WHERE worker_type IS NOT NULL AND employee_launch_model IS NULL")[0][0]
f["null_model_by_type_done"] = q("SELECT worker_type,stage='done',count(*) FROM tickets WHERE worker_type IS NOT NULL AND employee_launch_model IS NULL GROUP BY 1,2")
f["null_model_ids"] = h(q("SELECT id FROM tickets WHERE worker_type IS NOT NULL AND employee_launch_model IS NULL ORDER BY id"))
f["choices_of_others"] = h(q("SELECT id,employee_backend,employee_launch_model,employee_launch_reasoning_effort FROM tickets WHERE NOT (worker_type IS NOT NULL AND employee_launch_model IS NULL) ORDER BY id"))
f["choices_all"] = h(q("SELECT id,employee_backend,employee_launch_model,employee_launch_reasoning_effort FROM tickets ORDER BY id"))
f["filled_choice_counts"] = q("SELECT employee_backend,employee_launch_model,employee_launch_reasoning_effort,count(*) FROM tickets GROUP BY 1,2,3 ORDER BY 4 DESC LIMIT 12")
# ts_0027
f["datasets_columns_has_reports_every"] = "reports_every" in (cols("datasets") or [])
f["datasets_by_reports_every"] = dict(q("SELECT reports_every,count(*) FROM datasets GROUP BY 1")) if f["datasets_columns_has_reports_every"] else {"(none)": q("SELECT count(*) FROM datasets")[0][0]}
f["tickets"] = q("SELECT count(*) FROM tickets")[0][0]
f["integrity"] = q("PRAGMA quick_check")[0][0]
json.dump(f, open(out, "w"), indent=1)
print(json.dumps({k: v for k, v in f.items() if not isinstance(v, str) or len(v) < 70}, default=str)[:2500])
