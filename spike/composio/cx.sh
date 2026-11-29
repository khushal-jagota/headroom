#!/bin/sh
# cx METHOD PATH [JSON]  - one Composio v3.1 REST call. Prints the raw response body.
# Callers must pipe it through jq and print selected fields only.
set -eu
m=$1; p=$2; b=${3:-}
k=$(cat "$HOME/.config/composio-spike/api_key")
if [ -n "$b" ]; then
  curl -sS -X "$m" "https://backend.composio.dev/api/v3.1$p" -H "x-api-key: $k" -H 'Content-Type: application/json' -d "$b"
else
  curl -sS -X "$m" "https://backend.composio.dev/api/v3.1$p" -H "x-api-key: $k"
fi
