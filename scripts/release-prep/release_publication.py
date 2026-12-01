"""Build one fake publication for the feed from an admitted .app-next folder.
Usage: python3 -I mkpub.py FEED_JSON APP_NEXT_DIR ARCHIVE_SHA256 RUN_ID PUBLISHED_AT"""
import json, os, sys
feed, app, archive_sha, run_id, published = sys.argv[1:6]
m = json.load(open(f"{app}/manifest.json"))
live = json.load(open("/home/vps/Deployments/Panels/current/data/update-attempt.json"))["release"]
sha = m["app_sha"]
payload = {"source_run": {"repository": "khushal-jagota/headroom", "workflow_path": ".github/workflows/publish-typescript-release.yml",
           "workflow_ref": "khushal-jagota/headroom/.github/workflows/publish-typescript-release.yml@refs/heads/main",
           "ref": "refs/heads/main", "event": "push", "source_sha": sha, "run_id": run_id, "run_attempt": "1"},
           "publication_run_id": int(run_id), "artifact_source": "github-release", "artifact_id": int(run_id) + 1,
           "archive_sha256": archive_sha, "manifest": {k: m[k] for k in ("app_sha", "source_digest", "artifact_digest", "runtime_contract")},
           "expires_at": None, "schema_floor": live["schema_floor"], "compatibility": live["compatibility"],
           "parts": {"server": {"app_sha": sha, "artifact_digest": m["artifact_digest"]}, "screens": {"sha256": "0" * 64}, "machines": {}},
           "mac": None, "linux_executor": None}
pubs = json.load(open(feed)) if os.path.exists(feed) else []
pubs = [p for p in pubs if p["payload"]["source_run"]["source_sha"] != sha]
pubs.append({"tag_name": f"server-{sha}-{run_id}-1", "published_at": published, "proof_id": int(run_id) + 2, "payload": payload})
json.dump(pubs, open(feed, "w"), indent=1)
print(json.dumps({"sha": sha, "tag": pubs[-1]["tag_name"], "count": len(pubs)}))
