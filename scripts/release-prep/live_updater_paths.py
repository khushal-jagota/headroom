#!/usr/bin/env python3
"""List the repository paths that the live release's update code names, and check each one in a candidate commit.

Usage: live_updater_paths.py <live app folder> <candidate checkout> <candidate full SHA>

The live app folder is read only (for example /home/vps/Deployments/Panels/current/app).
The script reads string literals that start with a top-level folder name from the live
release's update, lifecycle and Mac runtime code. It reports each path as present in the
candidate tree, or absent. An absent path is not a failure by itself: build outputs such as
bin/panels, runtime/contract.json, node/bin/node and web/dist exist only in a built package.
Read the absent list and name each one.
"""
import re
import subprocess
import sys
from pathlib import Path

# A live release from before the machine folder rename has mac/runtime, a later one machine/runtime.
ROOTS = ("server/environments", "server/lifecycle", "server/executor/machine/runtime", "server/executor/machine/runtime")
TOP = "bin|server|web|runtime|node|scripts|static|assets|desktop|skills|agent_backends|ops|docs"
LITERAL = re.compile(r"""['"`]((?:%s)/[A-Za-z0-9_./@-]+)['"`]""" % TOP)


def main() -> int:
    live, checkout, sha = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
    paths = set()
    for root in ROOTS:
        for source in (live / root).rglob("*.ts"):
            if source.name.endswith(".test.ts") or "testing" in source.parts or "tests" in source.parts:
                continue
            paths.update(LITERAL.findall(source.read_text(encoding="utf-8")))
    tree = subprocess.run(
        ["git", "-C", checkout, "ls-tree", "-r", "--name-only", "-t", sha],
        check=True, capture_output=True, text=True,
    ).stdout.split("\n")
    present = set(tree)
    absent = sorted(p.rstrip("/") for p in paths if p.rstrip("/") not in present)
    print(f"live paths named: {len(paths)}; present in {sha}: {len(paths) - len(absent)}; absent: {len(absent)}")
    for path in absent:
        print("absent:", path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
