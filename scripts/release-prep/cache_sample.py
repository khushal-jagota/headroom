"""Sample existing cache files into a sanitized copy, then record what survived.

Run after copying Ticket logs and artifacts. Duplicate regular files only, never
a checkout or a symlink. The old machine leaves these checkout-free caches in
place. The candidate's first safe pass should remove only the ended caches.
Usage: python3 -I cache_sample.py prepare|inspect COPY_ROOT REPORT
"""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import time

mode, root_arg, report_arg = sys.argv[1:]
worktree = Path(__file__).resolve().parents[2]
root = Path(root_arg).resolve(strict=True)
if root.parent != worktree or not root.name.startswith("r"):
    raise ValueError("Use a private rehearsal root directly under the Ticket checkout")
data = root / "data"
tickets = data / "files/tickets"
if tickets.resolve(strict=True) != tickets:
    raise ValueError("The copy must have a private Ticket directory")
report = Path(report_arg).resolve()
if not report.is_relative_to(worktree):
    raise ValueError("Keep the report in the Ticket checkout")
source = Path("/home/vps/Deployments/Panels/current/data/files/tickets")
marker = ".panels-workspace.json"
limit = 512 * 1024 * 1024
machine = (tickets.parent / ".workspace-machine-id").read_text().strip()


def inventory(folder):
    if folder.is_symlink():
        raise ValueError("Cannot inventory a linked folder")
    digest = hashlib.sha256()
    size = files = 0
    present = folder.is_dir()
    if present:
        for path in sorted(folder.rglob("*")):
            assert not path.is_symlink()
            if path.is_file():
                assert path.stat().st_nlink == 1
                digest.update(os.fsencode(path.relative_to(folder)))
                with path.open("rb") as f:
                    digest.update(hashlib.file_digest(f, "sha256").digest())
                size += path.stat().st_size
                files += 1
    return dict(present=present, bytes=size, files=files, digest=digest.hexdigest())


def sample(src, dest, budget):
    left = budget
    count = 0
    for parent, dirs, names, directory in os.fwalk(src, follow_symlinks=False):
        if ".git" in dirs or ".git" in names:
            dirs.clear()
            continue
        dirs[:] = sorted(d for d in dirs if not (Path(parent) / d).is_symlink())
        for name in sorted(names):
            p = Path(parent) / name
            info = os.stat(name, dir_fd=directory, follow_symlinks=False)
            size = info.st_size
            if not stat.S_ISREG(info.st_mode) or not 0 < size <= left:
                continue
            target = dest / p.relative_to(src)
            target.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            with open(fd, "rb") as f:
                if not os.path.samestat(info, os.fstat(fd)):
                    raise ValueError("The sample changed during preparation")
                with target.open("xb") as out:
                    remaining = size
                    while remaining:
                        chunk = f.read(min(remaining, 1024 * 1024))
                        if not chunk:
                            raise ValueError("The sample shrank during preparation")
                        out.write(chunk)
                        remaining -= len(chunk)
            left -= size
            count += 1
            if count >= 4000 or left < 1024:
                return


if mode == "prepare":
    assert not report.exists()
    db = sqlite3.connect(f"file:{data}/planner.db?mode=ro", uri=True)
    rows = db.execute("""SELECT id,is_backlogged,ended_at FROM tickets
        JOIN ticket_workspace_lifecycle ON id=ticket_id WHERE deleted=0 AND machine_id=?
        AND (ended_at IS NULL OR ended_at>?) ORDER BY ended_at DESC""",
        ("75a49e78-97de-4e28-8dc5-79646761c46f", time.time() - 5 * 86400))
    selected = {}
    counts = dict(ended=0, active=0, backlogged=0)
    for ticket, backlog, end in rows:
        kind = "ended" if end else "backlogged" if backlog else "active"
        if counts[kind] >= (4 if end else 1):
            continue
        if not re.fullmatch(r"t_[a-z0-9]+", ticket) or ticket == worktree.parent.name:
            continue
        src, dst = source / ticket, tickets / ticket
        meta = src / marker
        if src.is_symlink() or meta.is_symlink() or not meta.is_file() or not dst.is_dir():
            continue
        if dst.resolve() != dst or (dst / marker).exists() or (dst / "worktree").exists():
            continue
        identity = json.loads(meta.read_text())
        if identity["ticket_id"] != ticket or identity["machine_id"] != machine:
            continue
        cache = dst / "build-cache"
        if cache.exists() or cache.is_symlink():
            raise ValueError("Prepare only in a fresh copy without cache folders")
        if end:
            original = src / "build-cache"
            if (src / "worktree").exists() or original.is_symlink() or not original.is_dir():
                continue
            sample(original, cache, limit // 4)
            if not cache.is_dir():
                continue
        else:
            cache.mkdir()
            (cache / "control").write_text(kind)
        with (dst / marker).open("x") as f:
            json.dump({k: identity[k] for k in ("ticket_id", "machine_id", "workspace_id")}, f)
        selected[ticket] = dict(kind=kind, cache=inventory(cache),
                                logs=inventory(dst / "logs"), artifacts=inventory(dst / "artifacts"))
        counts[kind] += 1
    db.close()
    with report.open("x") as f:
        json.dump(selected, f, indent=2)
    print(counts, sum(v["cache"]["bytes"] for v in selected.values() if v["kind"] == "ended"))
elif mode == "inspect":
    for ticket, initial in json.loads(report.read_text()).items():
        if not re.fullmatch(r"t_[a-z0-9]+", ticket):
            raise ValueError("Invalid sample Ticket")
        folder = tickets / ticket
        if folder.is_symlink():
            raise ValueError("Cannot inspect a linked Ticket")
        print(initial["kind"], json.dumps({
            "cache_present": (folder / "build-cache").exists(),
            "cache_equal": inventory(folder / "build-cache") == initial["cache"],
            "checkout_present": (folder / "worktree").exists(),
            "logs_equal": inventory(folder / "logs") == initial["logs"],
            "artifacts_equal": inventory(folder / "artifacts") == initial["artifacts"],
            "marker_present": (folder / marker).is_file(),
        }))
else:
    raise ValueError(mode)
