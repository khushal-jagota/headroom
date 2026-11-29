# Composio Gmail spike helpers

Spike code for the Ticket "Spike Gmail through Composio". It stays on this branch. Do not merge it.

- `bridge.mjs`: a stdio MCP server that forwards JSON-RPC to Composio's hosted MCP endpoint with the `x-api-key` header. Needed because headless Claude skips `headersHelper` in an untrusted folder.
- `headers.sh`: the Claude Code MCP `headersHelper` (works only in a trusted folder).
- `cx.sh`: one Composio v3.1 REST call. Pipe its output through `jq` and print selected fields only, because responses can hold tokens.
- `key_form.mjs`: a one-field key page with a single-use handoff, adapted from the Nango spike.

All read the key from `~/.config/composio-spike/api_key`. None holds the key.
