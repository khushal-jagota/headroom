"""Fingerprint a private rehearsal's retained history without exporting message bodies.

Run before and after the upgrade, with the first output as the optional baseline.
The output contains private IDs and hashes. Keep it with the copy.
"""
from collections import Counter
import hashlib
import itertools
import json
from pathlib import Path
import sqlite3
import sys

root = Path(__file__).resolve().parents[2] / '.release-checks'
db, out, *reference = [Path(p).resolve() for p in sys.argv[1:]]
if not all(p.is_relative_to(root) for p in (db, out, *reference)) or db.name != 'planner.db':
    raise ValueError('Expected private rehearsal paths')
baseline = json.loads(reference[0].read_text()) if reference else {}
c = sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)
c.execute('BEGIN')
query = c.execute
result = {'version': query('select version_num from alembic_version').fetchone()[0]}
previous = baseline.get('events', {})
events = {}
appended = Counter()
largest = {'bytes': 0}
history = query('select conversation_id,sequence,kind,cast(payload as blob),created_at '
                'from conversation_events order by conversation_id,sequence')
for cid, group in itertools.groupby(history, key=lambda event: event[0]):
    limit = previous.get(cid, {}).get('last')
    digest = hashlib.sha256()
    count = size = first = 0
    for _, seq, kind, body, stamp in group:
        if limit is not None and seq > limit:
            appended[kind] += 1
            continue
        digest.update(json.dumps([seq, kind, stamp, len(body)]).encode())
        digest.update(body)
        count += 1
        first = first or seq
        size += len(body)
        if size > largest['bytes']:
            largest = {'id': cid, 'first': first, 'last': seq, 'bytes': size}
        if kind == 'turn_ended':
            size = first = 0
        last = seq
    if count:
        events[cid] = {'count': count, 'last': last, 'digest': digest.hexdigest()}
result['appended'] = appended
result['events'] = events
result['largest'] = largest
result['count'] = sum(a['count'] for a in events.values())
result['differences'] = {}
if reference:
    result['differences']['events'] = sum(events.get(k) != v for k, v in previous.items())
for table, columns in {
    'conversations': 'conversation_id,latest_sequence,owner_read_through_sequence',
    'conversation_expired_ranges': '*',
    'owner_send_receipts': '*',
    'credentials': 'id,hex(ciphertext),hex(nonce),hex(encryption_context)',
    'tickets': 'id,stage,field_values,pending_proposal,proposal_id,is_backlogged',
    'managers': 'id,settled,title',
}.items():
    rows = {}
    for row in query(f'select {columns} from {table}'):
        if table == 'conversations':
            rows[row[0]] = row[1:]
        else:
            rows[hashlib.sha256(json.dumps(row,default=str).encode()).hexdigest()] = 1
    result[table] = rows
    if reference:
        before = baseline[table]
        result['differences'][table] = len(before.keys() - rows.keys())
        if table == 'conversations':
            for index, field in enumerate(('sequences', 'reads')):
                result['differences'][field] = sum((rows[k][index] or 0) < (v[index] or 0)
                                                   for k,v in before.items() if k in rows)
result['foreign_keys'] = len(query('pragma foreign_key_check').fetchall())
c.close()
out.write_text(json.dumps(result))
print(result['version'], result['count'], len(events), largest['bytes'], largest.get('last', 0) - largest.get('first', 1) + 1,
      'foreign keys', result['foreign_keys'], 'losses', result['differences'], 'appended', dict(appended))
if result['foreign_keys'] or any(result['differences'].values()):
    sys.exit(1)
