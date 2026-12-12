#!/usr/bin/env bash
# Check a running rootless demo from outside and from inside its namespaces, without sudo.
# Usage: check-rootless.sh [unit name] [port]. The defaults are panels-demo and 18867.
# The last check approves the sample proposal and then resets the demo.
set -euo pipefail

name=${1:-panels-demo}
port=${2:-18867}
app="$HOME/$name/app"
state="$HOME/$name/state"
origin="http://127.0.0.1:$port"
revision=$(sed -n 's/^PANELS_DEMO_REVISION=//p' "$app/revision.env")
pass() { printf 'ok    %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; exit 1; }
json() { node -e 'console.log(process.argv[1].split(".").reduce((v,k)=>v[k],JSON.parse(require("fs").readFileSync(0,"utf8"))))' "$1"; }
service() { systemctl --user show "$name.service" --value -p "$1"; }

health=$(curl -fsS --max-time 30 "$origin/api/health?expected_sha=$revision")
[ "$(json app_sha <<<"$health")" = "$revision" ] || fail "health: $health"
pass "health answers with $revision"

pid=$(service MainPID)
[ "$pid" -gt 1 ] || fail "$name.service has no main process"
inside() { nsenter --target "$pid" --user --mount --net --preserve-credentials "$@"; }

# Files: the live home, agent logins and keys are absent; the app is read-only; state is capped.
inside sh -c 'test "$(ls -A /home/vps)" = "$1"' sh "$name" || fail "/home/vps holds more than $name"
for path in /home/vps/Deployments /home/vps/.claude /home/vps/.codex /home/vps/.ssh /home/vps/.config; do
  inside test ! -e "$path" || fail "$path is visible"
done
pass "only $HOME/$name is visible under /home"
inside sh -c 'test -r "$1/server/demo/main.ts" && ! touch "$1/write-test" 2>/dev/null' sh "$app" ||
  fail "the app is writable"
pass "the app is read-only"
[ "$(inside findmnt -no FSTYPE,SIZE "$state" | tr -s ' ')" = "tmpfs 64M" ] || fail "state is not a 64 MiB tmpfs"
pass "state is a private 64 MiB tmpfs"

# Network: only loopback inside, no route out, no new sockets, no connect.
[ "$(inside sh -c 'tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d " "')" = lo ] || fail "interfaces other than lo"
inside sh -c 'test -z "$(tail -n +2 /proc/net/route)"' || fail "a route exists"
if inside curl -sS --max-time 5 -o /dev/null https://1.1.1.1 2>/dev/null; then fail "outbound HTTPS worked"; fi
pass "the network namespace has only loopback and no route out"
grep -q '^Seccomp:[[:space:]]*2$' "/proc/$pid/status" || fail "no seccomp filter on the process"
# A probe unit copies the installed service and swaps in a program that tries to reach out:
# a Unix socket on the host, TCP and UDP to the internet. Each attempt must fail.
units="$HOME/.config/systemd/user"
probe="$name-probe"
trap 'rm -f "$units/$probe.service"; systemctl --user daemon-reload' EXIT
{
  grep -v -e '^Requires=' -e '^After=' -e '^ExecStart=' -e '^Restart' "$units/$name.service" |
    sed 's/^Type=simple/Type=oneshot/'
  printf '%s\n' 'ExecStart=/usr/bin/node -e "let n = 0; const refused = () => ++n === 3 && process.exit(0); require(\x27net\x27).connect({ path: \x27/run/user/1000/bus\x27 }).on(\x27connect\x27, () => process.exit(1)).on(\x27error\x27, refused); require(\x27net\x27).connect(443, \x271.1.1.1\x27).on(\x27connect\x27, () => process.exit(1)).on(\x27error\x27, refused); require(\x27dgram\x27).createSocket(\x27udp4\x27).on(\x27error\x27, () => {}).send(\x27x\x27, 53, \x271.1.1.1\x27, (error) => (error ? refused() : process.exit(1)));"'
} >"$units/$probe.service"
systemctl --user daemon-reload
systemctl --user start "$probe.service" || fail "the probe reached out or failed to run: journalctl --user -u $probe.service"
pass "the service settings refuse a host Unix socket, outbound TCP and outbound UDP"

# Credentials: the process environment holds only HOME, TMPDIR and PATH.
[ "$(tr '\0' '\n' <"/proc/$pid/environ" | cut -d= -f1 | sort | tr '\n' ' ')" = "HOME PATH TMPDIR " ] ||
  fail "unexpected environment"
pass "the environment holds only HOME, PATH and TMPDIR"

# Caps: read the values that the kernel enforces for the service's cgroup.
cgroup=/sys/fs/cgroup$(service ControlGroup)
[ "$(cat "$cgroup/memory.max")" = 536870912 ] || fail "memory.max"
[ "$(cat "$cgroup/cpu.max")" = "50000 100000" ] || fail "cpu.max"
[ "$(cat "$cgroup/pids.max")" = 64 ] || fail "pids.max"
pass "memory 512 MiB, CPU 50%, 64 tasks"

# Reset: approve the sample proposal, reset, and check that the proposal returns.
queue() { curl -fsS --max-time 30 "$origin/api/review/queue"; }
waiting() { queue | json counts.new_entries; }
ticket=$(queue | json entries.0.id)
[ "$(waiting)" = 1 ] || fail "the sample proposal is not waiting"
curl -fsS --max-time 30 -H 'content-type: application/json' \
  -d '{"decision":"approve","field":"what_changes","proposal_id":1,"next_ceiling":"needs_implementation","next_holder":{"kind":"owner","id":"owner"},"attachments":[]}' \
  "$origin/api/tickets/$ticket/decision-operations/check:approval" >/dev/null
[ "$(waiting)" = 0 ] || fail "the approval did not apply"
systemctl --user start "$name-reset.service"
[ "$(waiting)" = 1 ] || fail "the reset did not restore the proposal"
pass "a reset restores the sample proposal"
