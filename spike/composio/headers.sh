#!/bin/sh
# Claude Code MCP headersHelper. Prints the Composio key header as JSON.
# The key stays in a private file outside the Ticket folders.
k=$(cat "$HOME/.config/composio-spike/api_key") || exit 1
printf '{"x-api-key":"%s"}\n' "$k"
