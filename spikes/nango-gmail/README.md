# Nango Gmail spike

A throwaway spike for the Ticket "Spike Gmail through Nango". It is not part of Panels.

`server.mjs` is a dependency-free MCP tool server (stdio). It reaches Gmail through
Nango's proxy. Nango keeps and refreshes the Google logins. The server holds only the
Nango secret key, read from `~/.config/nango-gmail-spike/secret-key` on each machine.

Tools: `list_accounts`, `search_mail`, `read_mail`, `send_mail`, `draft_for_approval`,
`send_draft`. Each mail tool takes the account's address. Sends go only to the connected
accounts' own addresses, plus an optional `~/.config/nango-gmail-spike/extra-recipients`.

A Claude session loads it from a `.mcp.json` in its working folder:

```json
{"mcpServers":{"nango-gmail":{"type":"stdio","command":"node","args":["/abs/path/server.mjs"]}}}
```

Codex and Antigravity take the same stdio command in their own MCP configuration.
