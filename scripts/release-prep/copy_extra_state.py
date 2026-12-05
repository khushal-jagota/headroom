"""Copy, read-only and as real bytes (no hard links), the live home stores that a release's start or
update cleanup deletes, plus each Ticket's artifacts/ and logs/ for the artifact link check.
Run after copy_and_sanitize.py. Usage: python3 -I copy_extra_state.py REHEARSAL_ROOT EVIDENCE_JSON [STORE ...]
Default stores: executor-uploads executor-upload-archive cache/git-mirrors mac-updates."""
import json, os, shutil, sys, time

LIVE = "/home/vps/Deployments/Panels/current/data"
root, evidence = sys.argv[1], sys.argv[2]
stores = sys.argv[3:] or ["executor-uploads", "executor-upload-archive", "cache/git-mirrors", "mac-updates"]
data = os.path.join(root, "data")
target = os.path.realpath(data)
worktree = os.path.realpath(os.path.join(os.path.dirname(__file__), "../.."))
live = os.path.realpath(LIVE)
assert os.path.isdir(data), data
if os.path.commonpath([target, live]) == live:
    assert target.startswith(worktree + os.sep) and worktree != live, data


def size(path):
    files = total = 0
    for top, dirs, names in os.walk(path):
        for n in names:
            p = os.path.join(top, n)
            if not os.path.islink(p):
                files += 1
                total += os.lstat(p).st_size
    return files, total


out = {"stores": {}}
for store in stores:
    src, dst = os.path.join(LIVE, store), os.path.join(data, store)
    if not os.path.exists(src):
        out["stores"][store] = {"present_on_live": False}
        continue
    started = time.perf_counter()
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copytree(src, dst, symlinks=True)
    files, total = size(dst)
    out["stores"][store] = {"files": files, "bytes": total, "copy_seconds": round(time.perf_counter() - started, 1)}

started = time.perf_counter()
tickets = 0
for ticket in sorted(os.listdir(os.path.join(LIVE, "files", "tickets"))):
    for part in ("artifacts", "logs"):
        src = os.path.join(LIVE, "files", "tickets", ticket, part)
        if os.path.isdir(src) and not os.path.islink(src):
            shutil.copytree(src, os.path.join(data, "files", "tickets", ticket, part), symlinks=True)
    tickets += 1
files, total = size(os.path.join(data, "files", "tickets"))
out["ticket_files"] = {"tickets": tickets, "files": files, "bytes": total, "copy_seconds": round(time.perf_counter() - started, 1)}
json.dump(out, open(evidence, "w"), indent=1)
print(json.dumps(out, indent=1))
