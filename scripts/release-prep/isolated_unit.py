"""Start one private release rehearsal command inside its loopback network.

Usage: python3 -I isolated_unit.py ROOT home|machine|installer|probe COMMAND ...
The namespace owner must already have brought up only lo. See README.md.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys


def require_loopback(owner, expected):
    if os.readlink(f'/proc/{owner}/ns/net') != expected:
        raise ValueError('Unexpected network namespace')
    interfaces = Path(f'/proc/{owner}/net/dev').read_text().splitlines()[2:]
    if [line.split(':', 1)[0].strip() for line in interfaces] != ['lo']:
        raise ValueError('Expected only the private loopback device')


def directory(path):
    if not path.is_dir() or path.resolve(strict=True) != path:
        raise ValueError('Missing or redirected rehearsal directory')
    return str(path)


script = Path(__file__).resolve()
harness = script.parent
python = ['/usr/bin/python3', '-I', str(script)]
if sys.argv[1] == '--check':
    # Check after entry too. A unit starts asynchronously and a PID can expire.
    require_loopback('self', sys.argv[2])
    os.execv(sys.argv[3], sys.argv[3:])

root, role, *command = sys.argv[1:]
config = json.loads((Path(root) / 'shim/isolation.json').read_text())
source = Path(config['source'])
alias = Path('/run/user') / str(os.getuid()) / source.name
if not re.fullmatch(r'[a-z][a-z0-9-]{4,24}', source.name):
    raise ValueError('Unsafe copy name')
if source.parent != harness.parent.parent / '.release-checks' or Path(root) not in (alias, source):
    raise ValueError('Expected a private worktree copy')
if role not in ('home', 'machine', 'installer', 'probe') or not command:
    raise ValueError('Unknown rehearsal command')
pid = int(config['pid'])
ns = config['namespace']
if ns == config['host_namespace']:
    raise ValueError('Expected a private network')

if role != 'probe' and Path(root) == alias:
    # Inside the sandbox, the host copy is masked. Ask the user manager to
    # run this script on the host and validate its inputs there before entry.
    require_loopback('self', ns)
    unit = 'panels-rehearsal-' + source.name + {
        'home': '', 'machine': '-mach', 'installer': '-installer',
    }[role] + '.service'
    options = ['/usr/bin/systemd-run', '--user', '--quiet', '--collect', '--unit=' + unit,
               '-p', 'MemoryMax=' + ('4G' if role == 'machine' else '8G'), '-p', 'MemorySwapMax=0',
               '-p', 'UMask=0077', '-p', 'KillMode=mixed', '-p', 'TimeoutStopSec=90']
    if role == 'machine':
        options += ['-p', 'Delegate=yes']
    if role == 'installer':
        options += ['-p', 'SuccessExitStatus=2']
    os.execv(options[0], [*options, *python, str(source), role, *command])

if Path(root) != source or os.readlink('/proc/self/ns/net') != config['host_namespace']:
    raise ValueError('Enter from the original host only')
require_loopback(pid, ns)
directory(alias)
if any(alias.iterdir()):
    raise ValueError('Expected an empty private mount point')

# Runtime ownership uses the platform default even when TMPDIR is set.
system_temp = subprocess.check_output(
    ['/usr/bin/node', '-p', "require('node:os').tmpdir()"], env={}, text=True
).strip()
prefix = [
    '/usr/bin/nsenter', '--target', str(pid), '--user', '--net', '--preserve-credentials',
    '/usr/bin/unshare', '--map-user=' + str(os.getuid()), '--map-group=' + str(os.getgid()),
    *python, '--check', ns,
    '/usr/bin/bwrap', '--ro-bind', '/', '/', '--tmpfs', '/home',
    '--ro-bind', str(harness), str(harness), '--bind', directory(source), str(alias),
    '--bind', directory(source / 'tmp'), system_temp,
    '--proc', '/proc', '--dev', '/dev', '--chdir', str(alias),
]
if role == 'machine':
    revision = config['baseline']
    if not re.fullmatch('[a-f0-9]{40}', revision):
        raise ValueError('Invalid executor revision')
    # Only the machine sees the predecessor executor in place of its home.
    prefix += ['--ro-bind', directory(source.parent / 'pkg/old/mach'), str(alias / ('.release-' + revision))]
os.execv(prefix[0], [*prefix, '--', *command])
