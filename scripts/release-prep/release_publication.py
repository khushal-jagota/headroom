"""Build one fake publication for the feed from an admitted .app-next folder.
Usage: python3 -I mkpub.py FEED_JSON APP_NEXT_DIR ARCHIVE_SHA256 RUN_ID PUBLISHED_AT [LINUX_EXECUTOR_PUBLICATION_JSON LINUX_EXECUTOR_ARCHIVE]
Set REHEARSAL_LIVE_RELEASE_JSON to the release record supplied with the copy.
Set REHEARSAL_RELEASE_REPOSITORY to serve a repository name other than khushal-jagota/panels.
With the two optional paths (from a first-install package's machine/ folder), the publication carries the
real Linux executor part, and the feed serves its archive, so the copy's home machine really updates."""
import json, os, sys
feed, app, archive_sha, run_id, published = sys.argv[1:6]
m = json.load(open(f"{app}/manifest.json"))
with open(os.environ["REHEARSAL_LIVE_RELEASE_JSON"]) as source:
    record = json.load(source)
live = record.get("release", record)
repository = os.environ.get("REHEARSAL_RELEASE_REPOSITORY", "khushal-jagota/panels")
sha = m["app_sha"]
payload = {"source_run": {"repository": repository, "workflow_path": ".github/workflows/publish-typescript-release.yml",
           "workflow_ref": f"{repository}/.github/workflows/publish-typescript-release.yml@refs/heads/main",
           "ref": "refs/heads/main", "event": "push", "source_sha": sha, "run_id": run_id, "run_attempt": "1"},
           "publication_run_id": int(run_id), "artifact_source": "github-release", "artifact_id": int(run_id) + 1,
           "archive_sha256": archive_sha, "manifest": {k: m[k] for k in ("app_sha", "source_digest", "artifact_digest", "runtime_contract")},
           "expires_at": None, "schema_floor": live["schema_floor"], "compatibility": live["compatibility"],
           "parts": {"server": {"app_sha": sha, "artifact_digest": m["artifact_digest"]}, "screens": {"sha256": "0" * 64}, "machines": {}},
           "mac": None, "linux_executor": None}
if len(sys.argv) > 7:
    lx = json.load(open(sys.argv[6]))
    assert lx["application_revision"] == sha and lx["platform"] == "linux", lx
    asset = int(run_id) + 3
    payload["linux_executor"] = {"artifact_source": "github-release", "artifact_id": asset, "archive_sha256": lx["archive_sha256"], "archive_size": lx["archive_size"]}
    payload["parts"]["machines"]["linux-x86_64"] = {"archive_sha256": lx["archive_sha256"], "build_id": lx["build_id"]}
    # GitHub's release asset is a stored zip of the archive and its proof, as the publish workflow uploads it.
    import zipfile
    bundle = os.path.join(os.path.dirname(os.path.abspath(feed)), f"linux-executor-{sha}.zip")
    with zipfile.ZipFile(bundle, "w", zipfile.ZIP_STORED) as z:
        z.write(sys.argv[7], "panels-linux-executor.tar.gz"); z.write(sys.argv[6], "linux-executor-publication.json")
    payload["files"] = {str(asset): bundle}
pubs = json.load(open(feed)) if os.path.exists(feed) else []
pubs = [p for p in pubs if p["payload"]["source_run"]["source_sha"] != sha]
pubs.append({"tag_name": f"server-{sha}-{run_id}-1", "published_at": published, "proof_id": int(run_id) + 2, "payload": payload})
json.dump(pubs, open(feed, "w"), indent=1)
print(json.dumps({"sha": sha, "tag": pubs[-1]["tag_name"], "count": len(pubs)}))
