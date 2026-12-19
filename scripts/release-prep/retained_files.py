"""Compare the seed's copied files with a trial. Usage: retained_files.py SEED TRIAL REPORT

Use before the next press. The first press is the retention cutoff. Keep this
report next to the trial. A missing file is allowed only for expired artifacts.
"""
from collections import Counter
from datetime import datetime
import hashlib
import json
from pathlib import Path
import sqlite3
import sys

root = Path(__file__).resolve().parents[2] / '.release-checks'
seed, trial, report = (Path(arg).resolve() for arg in sys.argv[1:])
if not all(p.is_relative_to(root) for p in (seed, trial, report)) or seed == trial:
    raise ValueError('Expected separate private roots')
attempt = json.loads((trial / 'data/update-attempt.json').read_text())
pressed = datetime.fromisoformat(attempt['steps']['pressed']).timestamp()
# Keep the predecessor as the independent reference for file loss.
db = sqlite3.connect((seed / 'data/planner.db').as_uri() + '?mode=ro', uri=True)
expiry = {key: end is not None and end + 7 * 86400 <= pressed
          for key, end in db.execute('SELECT id,done_at FROM tickets')}
# The first predecessor with done_at still holds deletion markers in the old table.
if db.execute("SELECT 1 FROM sqlite_schema WHERE name='ticket_workspace_deletions'").fetchone():
    deleted = db.execute('SELECT ticket_id FROM ticket_workspace_deletions')
else:
    deleted = db.execute('SELECT ticket_id FROM ticket_workspace_lifecycle WHERE deleted=1')
expiry.update((key, True) for key, in deleted)
db.close()


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            result.update(chunk)
    return result.digest()


stats = Counter()
expired = set()
for area in ('tickets', 'conversations'):
    start = seed / 'data/files' / area
    end = trial / 'data/files' / area
    if not start.is_dir() or not end.is_dir():
        raise ValueError('Missing file root')
    for path in start.rglob('*'):
        name = path.relative_to(start)
        dest = end / name
        if path.resolve() != path or dest.resolve() != dest:
            raise ValueError('Unexpected link')
        if path.is_dir():
            continue
        if not dest.is_file():
            if area == 'tickets' and name.parts[1] == 'artifacts' and expiry.get(name.parts[0]):
                expired.add(name.parts[0])
                stats['expired'] += 1
            else:
                stats['missing'] += 1
        elif path.stat().st_size != dest.stat().st_size or digest(path) != digest(dest):
            stats['changed'] += 1
        else:
            stats[name.parts[1] if area == 'tickets' else area] += 1
            stats['bytes'] += path.stat().st_size
stats['expired_tickets'] = len(expired)
report.write_text(json.dumps(stats))
print(dict(stats))
if stats['missing'] or stats['changed']:
    sys.exit(1)
