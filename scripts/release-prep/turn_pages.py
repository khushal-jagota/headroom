"""Read the largest private turn through the HTTP view API. Store only hashes and timings.

Run in the private network. Usage: turn_pages.py PORT HISTORY_JSON OUTPUT_JSON old|new [SAME_VERSION_BASELINE]
"""
import hashlib
import json
from pathlib import Path
import sys
import time
from urllib.parse import quote, urlencode
from urllib.request import build_opener, ProxyHandler

port, history, output, version, *reference = sys.argv[1:]
if not port.isdecimal() or not 0 < int(port) <= 65535 or int(port) == 8767 or version not in ('old', 'new'):
    raise ValueError('Expected a private port and release')
largest = json.loads(Path(history).read_text())['largest']
url = f"http://127.0.0.1:{port}/api/conversation/conversations/{quote(largest['id'], safe='')}/view"
client = build_opener(ProxyHandler({}))
result = {}
start = time.monotonic()


def request(path, **params):
    with client.open(url + path + '?' + urlencode(params), timeout=60) as response:
        return json.load(response)


def digest(items):
    return hashlib.sha256(json.dumps(items, sort_keys=True).encode()).hexdigest()


def walk(lens, scope=None):
    before = time.monotonic()
    if scope is None:
        snapshot = request('', lens=lens)
        assert snapshot['coverage']['through_sequence'] >= largest['last']
        page = snapshot['page']
        scope = page['scope']
    else:
        page = request('/pages', lens=lens, scope=json.dumps(scope))
    rows = []
    sizes = []
    reversals = 0
    while True:
        assert page['scope'] == scope and page['lens'] == lens
        sizes.append(page['body_bytes'])
        rows[:0] = page['items']
        if not page['older']:
            break
        older = request('/pages', lens=lens, scope=json.dumps(scope),
                        cursor=json.dumps(page['older']), direction='older')
        assert older['newer'] and older['items']
        back = request('/pages', lens=lens, scope=json.dumps(scope),
                       cursor=json.dumps(older['newer']), direction='newer')
        # A byte-limited reverse page can have a different outer boundary.
        count = min(len(back['items']), len(page['items']))
        assert count and back['items'][:count] == page['items'][:count]
        reversals += 1
        page = older
    keys = [row['key'] for row in rows]
    assert len(keys) == len(set(keys))
    order = [(r['order']['sequence'], r['order']['slot']) for r in rows]
    assert order == sorted(order)
    result[f"{lens}-{scope['kind']}-{len(result)}"] = dict(
        seconds=round(time.monotonic() - before, 4), pages=len(sizes), reverse=reversals,
        bytes=sum(sizes), rows=len(rows), keys=digest(keys), bodies=digest(rows))
    return rows


for lens in (['full', 'focus', 'team'] if version == 'new' else ['full', 'focus']):
    rows = walk(lens)
    if lens == 'full':
        scopes = [dict(kind=row['kind'], key=row['key']) for row in rows
                  if row['kind'] in ('turn', 'work_group')
                  and largest['first'] <= row['order']['sequence'] <= largest['last']]
        assert scopes
        for scope in scopes:
            walk(lens, scope)
Path(output).write_text(json.dumps(result, indent=2))
for k, v in result.items():
    print(k, *(v[i] for i in ('seconds', 'pages', 'reverse', 'bytes', 'rows')))

if reference:
    previous = json.loads(Path(reference[0]).read_text())
    assert result.keys() == previous.keys()
    for label, page in result.items():
        for key in page.keys() - {'seconds'}:
            assert page[key] == previous[label][key], (label, key)
