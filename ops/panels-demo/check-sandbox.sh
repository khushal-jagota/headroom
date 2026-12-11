#!/usr/bin/env bash
# Check the filesystem boundary without installing a service or accessing home data.
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/../.." && pwd)
unit="$root/ops/panels-demo/panels-demo.service"
size=$(sed -n 's|^TemporaryFileSystem=/var/lib/panels-demo:rw,size=\([0-9][0-9]*\)M,.*$|\1|p' "$unit")
grep -Fxq 'ProtectHome=yes' "$unit"
grep -Fxq 'ProtectSystem=strict' "$unit"
test -n "$size"

bwrap --unshare-user --uid 65534 --gid 65534 --unshare-pid --die-with-parent \
  --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
  --ro-bind "$root" /opt/panels-demo --proc /proc --dev /dev --tmpfs /home \
  --size "$((size * 1048576))" --tmpfs /var/lib/panels-demo --chmod 1777 /var/lib/panels-demo \
  --clearenv --setenv PATH /usr/bin:/bin --chdir /opt/panels-demo \
  /usr/bin/sh -eu -c '
    test ! -e /home/vps
    test -r server/demo/main.ts
    test ! -w server/demo/main.ts
    test -w /var/lib/panels-demo
    if dd if=/dev/zero of=/var/lib/panels-demo/cap-test bs=1048576 count="$(($1 + 1))" status=none; then
      exit 1
    fi
    test "$(stat -c %s /var/lib/panels-demo/cap-test)" -eq "$(($1 * 1048576))"
    printf "Home hidden, application read-only, state capped at %s MiB.\n" "$1"
  ' sh "$size"
