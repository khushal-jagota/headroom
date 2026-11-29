# Composio Gmail spike helpers

Spike code for the Ticket "Spike Gmail through Composio". It stays on this branch. Do not merge it.

- `headers.sh`: the Claude Code MCP `headersHelper`. It reads the Composio key from `~/.config/composio-spike/api_key` and prints the header as JSON.
- `cx.sh`: one Composio v3.1 REST call. Pipe its output through `jq` and print selected fields only, because responses can hold tokens.

Neither file holds the key.
