"""Verify downloaded GitHub Release assets against the qualified Actions and signing receipts.

Usage: python3 -I verify_publication_assets.py DIRECTORY OUT_JSON
DIRECTORY also holds release-assets.json, qualified/qualified.json, the installed-upgrade
artifacts, and qualified-mac-runtime.actions.zip downloaded by the Mac runtime artifact ID.
"""
import hashlib
import json
import re
import sys
import tarfile
import zipfile
from pathlib import Path


root, output = map(Path, sys.argv[1:3])


def read(name):
    return json.loads((root / name).read_text())


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def archive_digest(package, member):
    with zipfile.ZipFile(package) as archive, archive.open(member) as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def package_json(package, name):
    with zipfile.ZipFile(package) as archive:
        return json.loads(archive.read(name))


actions = read("publication-actions.json")
publication = read("publication.json")
audit = read("publication-audit.json")
qualified = read("qualified/qualified.json")
release = read("release-assets.json")
assets = {asset["name"]: asset for asset in release["assets"]}
artifacts = {artifact["id"]: artifact for artifact in audit["artifacts"]}
sha = qualified["source_sha"]
assert sha == audit["build_run"]["source_sha"] == publication["manifest"]["app_sha"]
assert qualified["head"] == audit["qualified_pull_head"]
assert qualified["run"] == audit["build_run"]["run_id"]
assert qualified["attempt"] == audit["build_run"]["run_attempt"]
assert release["targetCommitish"] == sha
assert release["tagName"] == f"server-{sha}-{audit['publishing_run']['run_id']}-{audit['publishing_run']['run_attempt']}"
assert publication["artifact_source"] == "github-release" and publication["expires_at"] is None

published_hashes = {}
for name, asset in assets.items():
    assert Path(name).name == name, name
    path = root / name
    actual = digest(path)
    assert f"sha256:{actual}" == asset["digest"] and path.stat().st_size == asset["size"], name
    published_hashes[name] = actual

payloads = {}
for asset_name, key, member in (
    ("app.zip", None, "panels-app.tar.gz"),
    ("linux-executor.zip", "linux_executor", "panels-linux-executor.tar.gz"),
    ("mac-home.zip", "mac_home", "panels-app.tar.gz"),
    ("mac.zip", "mac", "panels-mac-runtime.tar.gz"),
):
    original = actions[key] if key else actions
    permanent = publication[key] if key else publication
    asset = assets[asset_name]
    original_id = original["artifact_id"]
    assert int(asset["apiUrl"].rsplit("/", 1)[1]) == permanent["artifact_id"], asset_name
    if key == "mac":
        assert int(audit["publishing_run"]["run_id"]) == artifacts[original_id]["workflow_run"]["id"]
    else:
        assert qualified["artifacts"][asset_name.removesuffix(".zip")] == original_id
        assert int(qualified["run"]) == artifacts[original_id]["workflow_run"]["id"]
    actual = archive_digest(root / asset_name, member)
    assert actual == original["archive_sha256"] == permanent["archive_sha256"], asset_name
    assert asset["digest"] == artifacts[original_id]["digest"], asset_name
    payloads[asset_name] = {"actions_id": original_id, "archive_sha256": actual,
                            "zip_sha256": published_hashes[asset_name]}

for name in ("build", "mac-home-build", "machine-compatibility-linux", "machine-compatibility-darwin"):
    artifact = artifacts[qualified["artifacts"][name]]
    assert int(qualified["run"]) == artifact["workflow_run"]["id"], name
    assert artifact["digest"] == "sha256:" + published_hashes[name + ".zip"], name

unsigned_zip = root / "qualified-mac-runtime.actions.zip"
signed_zip = root / "mac.zip"
unsigned_id = qualified["artifacts"]["mac"]
assert "sha256:" + digest(unsigned_zip) == artifacts[unsigned_id]["digest"]
assert int(qualified["run"]) == artifacts[unsigned_id]["workflow_run"]["id"]
signing = package_json(signed_zip, "signing-proof.json")
for prefix, package in (("qualified", unsigned_zip), ("signed", signed_zip)):
    receipt = package_json(package, "mac-runtime-publication.json")
    assert receipt["application_revision"] == sha
    archive_hash = archive_digest(package, "panels-mac-runtime.tar.gz")
    assert archive_hash == receipt["archive_sha256"] == signing[f"{prefix}_archive_sha256"]
    assert receipt["build_id"] == signing[f"{prefix}_build_id"]
    assert receipt["launcher_sha256"] == signing[f"{prefix}_launcher_sha256"]
assert re.fullmatch(r"[A-Z0-9]{10}", signing["team"])
assert re.fullmatch(r"[0-9a-f-]{36}", signing["notarization_id"])

test_inputs = {}
for platform, keys, home, machine in (
    ("linux", ("app", "build", "linux-executor"), actions["archive_sha256"],
     actions["linux_executor"]["archive_sha256"]),
    ("darwin", ("mac-home", "mac-home-build", "mac"), actions["mac_home"]["archive_sha256"],
     signing["qualified_archive_sha256"]),
):
    tested = read(f"installed-upgrade/installed-upgrade-{platform}/qualification-inputs.json")["candidate"]
    assert tested["sha"] == sha and tested["native_build_run"] == qualified["run"], platform
    assert list(map(int, tested["artifact_ids"])) == [qualified["artifacts"][key] for key in keys], platform
    assert tested["home_sha256"] == home and tested["machine_sha256"] == machine, platform
    test_inputs[platform] = tested

linux_receipt = package_json(root / "linux-executor.zip", "linux-executor-publication.json")
assert linux_receipt["application_revision"] == sha
assert linux_receipt["archive_sha256"] == payloads["linux-executor.zip"]["archive_sha256"]
for machine, asset_name, build_id in (
    ("linux-x86_64", "linux-executor.zip", linux_receipt["build_id"]),
    ("darwin-arm64", "mac.zip", signing["signed_build_id"]),
):
    assert publication["parts"]["machines"][machine] == {
        "archive_sha256": payloads[asset_name]["archive_sha256"], "build_id": build_id,
    }, machine


def inventory(package):
    records = {}
    with zipfile.ZipFile(package) as archive, archive.open("panels-mac-runtime.tar.gz") as stream:
        with tarfile.open(fileobj=stream, mode="r|gz") as tar:
            for entry in tar:
                # Git's POSIX relative paths agree across archive producers.
                name = entry.name.removeprefix("./").rstrip("/")
                assert name not in records, name
                content = None
                if entry.isfile():
                    with tar.extractfile(entry) as data:
                        content = data.read() if name == "mac-runtime.json" else hashlib.file_digest(data, "sha256").hexdigest()
                records[name] = (entry.type, entry.mode, entry.linkname, content)
    return records


before, after = inventory(unsigned_zip), inventory(signed_zip)
launcher = "launcher/Panels TypeScript.app/Contents/"
seal = {launcher + "_CodeSignature", launcher + "_CodeSignature/CodeResources"}
changed = {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}
assert changed <= seal | {"mac-runtime.json", launcher + "MacOS/Panels"}, sorted(changed)
for name in changed - seal:
    assert before[name][:3] == after[name][:3], name
old_id = signing["qualified_build_id"].encode()
new_id = signing["signed_build_id"].encode()
assert before["mac-runtime.json"][3].count(old_id) == 1
assert before["mac-runtime.json"][3].replace(old_id, new_id) == after["mac-runtime.json"][3]

result = {
    "source_sha": sha, "qualified_tree": qualified["tree"], "qualified_run": qualified["run"],
    "publishing_run": audit["publishing_run"]["run_id"], "main_sha": audit["publishing_run"]["source_sha"],
    "payloads": payloads, "installed_upgrade_inputs": test_inputs, "published_asset_sha256": published_hashes,
    "mac_signing": {**signing, "changed_payload_paths": sorted(changed),
                    "other_payload_entries_equal": len(before.keys() & after.keys()) - len(changed & before.keys() & after.keys())},
}
output.write_text(json.dumps(result, indent=2) + "\n")
print(f"Verified {len(assets)} release assets and the Mac signing-only transition for {sha}.")
