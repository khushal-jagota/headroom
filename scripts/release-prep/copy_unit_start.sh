#!/bin/bash
# Start the copy home (whatever R/app selects) as the transient user unit $UNIT, sandboxed:
# all of /home read-only except the rehearsal root. PATH starts with the copy-only systemctl shim.
# Usage: server_start.sh R PORT UNIT [extra env assignments...]
set -eu
R=$1 PORT=$2 UNIT=$3; shift 3
mkdir -p "$R/home/.codex" "$R/home/.claude" "$R/home/.gemini" "$R/scratch" "$R/workspace" "$R/s" "$R/secrets" "$R/data/logs" "$R/tmp"
chmod 700 "$R/s" "$R/secrets"
[ -f "$R/secrets/update-token" ] || printf 'inert-rehearsal-token\n' > "$R/secrets/update-token"
chmod 600 "$R/secrets/update-token"
cat > "$R/config.yaml" <<YAML
port: $PORT
tick_seconds: 60
dispatch_enabled: false
notifications_enabled: false
boundary_hour: 5
YAML
/usr/bin/systemctl --user reset-failed "$UNIT" 2>/dev/null || true
/usr/bin/systemd-run --user --quiet --unit="$UNIT" --description="Panels rehearsal copy home" \
  -p MemoryMax=8G -p MemorySwapMax=0 -p KillMode=mixed -p TimeoutStopSec=90 \
  -p ProtectHome=read-only -p ReadWritePaths="$R" \
  /usr/bin/env -i \
  HOME="$R/home" USER=vps LOGNAME=vps SHELL=/bin/bash LANG=C.UTF-8 PATH="$R/shim:/usr/bin:/bin" TMPDIR="$R/tmp" \
  CODEX_HOME="$R/home/.codex" CLAUDE_CONFIG_DIR="$R/home/.claude" GEMINI_HOME="$R/home/.gemini" \
  PLAN_CONFIG_PATH="$R/config.yaml" PLAN_DB_PATH="$R/data/planner.db" PLAN_PORT="$PORT" \
  PLAN_DISPATCH_ENABLED=false PLAN_NOTIFICATIONS_ENABLED=false \
  PLAN_LOGS_DIR="$R/data/logs" PLAN_BACKUP_DIR="$R/data/backups" \
  PLAN_DISPATCHER_LOCK_PATH="$R/data/dispatcher.lock" \
  PLAN_SERVER_CONTROL_SOCKET="$R/s/c.sock" PLAN_SERVER_LIFECYCLE_LEASE_PATH="$R/s/lease.lock" \
  PLAN_UPDATE_TOKEN_FILE="$R/secrets/update-token" \
  PLAN_WORKER_UNIT_PREFIX="panels-rehearsal-$(basename "$R")-w-" \
  PLAN_WORKSPACE_ROOT="$R/workspace" PLAN_TICKET_SCRATCH_ROOT="$R/scratch" PLAN_TICKET_SCRATCH_DATABASE="$R/data/planner.db" \
  PLAN_CREDENTIAL_KEY_PATH="$R/data/credential-secrets/key" \
  "$@" \
  /bin/bash -c '
    entrypoint=$${REHEARSAL_HOME_ENTRYPOINT:-panels-launcher}
    case "$$entrypoint" in
      panels|panels-launcher) ;;
      *) exit 2 ;;
    esac
    echo $$$$ > "$0/launcher.pid"
    date +%s.%N > "$0/launch.time"
    exec "$0/app/bin/$$entrypoint" serve >>"$0/serve.log" 2>&1 </dev/null
  ' "$R"
sleep 1
echo "launcher pid $(cat "$R/launcher.pid") unit $UNIT"
