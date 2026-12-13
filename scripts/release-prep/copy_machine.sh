#!/bin/bash
# The copy-only home machine. It runs live's machine code with system Node (so stop_copy.py,
# which counts processes whose executable lives in R, does not wait for it), sandboxed to R.
# Usage: machine.sh start|stop R
set -eu
ACT=$1 R=$2
L=${LIVE_SHA:?set LIVE_SHA to the full live SHA}
SOCKET=${REHEARSAL_EXECUTOR_SOCKET:-"$R/data/executor-link/server.sock"}
UNIT="panels-rehearsal-$(basename "$R")-mach.service"
case "$ACT" in
start)
  mkdir -p "$R/mhome" "$R/mdata"; chmod 700 "$R/mhome" "$R/mdata"
  mount_options=()
  if [ -n "${REHEARSAL_EXECUTOR_BIND_PATH:-}" ]; then
    mount_options=(-p "BindPaths=$R/data:$REHEARSAL_EXECUTOR_BIND_PATH" -p PrivateNetwork=yes)
  fi
  /usr/bin/systemctl --user reset-failed "$UNIT" 2>/dev/null || true
  /usr/bin/systemd-run --user --quiet --unit="$UNIT" --description="Panels rehearsal copy machine" \
    -p Delegate=yes -p KillMode=mixed -p TimeoutStopSec=30 -p MemoryMax=4G -p UMask=0077 \
    -p ProtectHome=read-only -p ReadWritePaths="$R" "${mount_options[@]}" \
    /usr/bin/env -i HOME="$R/mhome" PLAN_EXECUTOR_ROOT="$R/mdata" PLAN_APP_ROOT="$R/.release-$L" PLAN_APP_SHA=$L \
    LANG=C.UTF-8 PATH="$R/.release-$L/bin:/usr/bin:/bin" TMPDIR="$R/tmp" \
    /bin/bash -c 'echo $$$$ > "$0/machine.pid"; exec /usr/bin/node "$0/.release-'$L'/server/executor/mac/entrypoint.ts" executor run --executor-id 75a49e78-97de-4e28-8dc5-79646761c46f --application-revision '${MACH_REV:-$L}' --panels-server-url "$1" >>"$0/machine.log" 2>&1 </dev/null' "$R" "$SOCKET"
  sleep 1; echo "machine pid $(cat "$R/machine.pid")";;
stop)
  pid=$(cat "$R/machine.pid"); grep -q "executor-id" /proc/$pid/cmdline && kill -TERM "$pid"
  for i in $(seq 1 300); do [ -e /proc/$pid ] || break; sleep 0.1; done
  [ -e /proc/$pid ] && { echo "machine $pid still running"; exit 1; } || echo "machine $pid stopped";;
esac
