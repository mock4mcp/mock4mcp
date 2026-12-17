---
name: mock4mcp
description: Connect to and call mock4mcp's mock MCP servers (HubSpot, Gmail, GitHub, Slack, Linear, Notion, Google Calendar) for testing without real accounts. Use when asked to try, call, or test against a mock MCP server, get a mock4mcp token, or look up mock server URLs and tools.
---

# Using mock4mcp

mock4mcp hosts realistic mock MCP servers with sample data and a real OAuth 2.1 flow where any email signs in. Each email gets a private sandbox; writes persist until it re-seeds after 72 hours idle.

## Servers

| Server | MCP URL |
|---|---|
| Mock GitHub | `https://github.mock4mcp.dev/mcp` |
| Mock Gmail | `https://gmail.mock4mcp.dev/mcp` |
| Mock Google Calendar | `https://calendar.mock4mcp.dev/mcp` |
| Mock HubSpot | `https://hubspot.mock4mcp.dev/mcp` |
| Mock Linear | `https://linear.mock4mcp.dev/mcp` |
| Mock Notion | `https://notion.mock4mcp.dev/mcp` |
| Mock Slack | `https://slack.mock4mcp.dev/mcp` |

The live list with every tool: `https://www.mock4mcp.dev/.well-known/mcp/server-cards.json`.

## Call a server from the shell

Requires `curl` and `jq`. Use a fresh email per test run so you start from the seed data.

```bash
export M4M_EMAIL="test+$(date +%s)@example.com"
export M4M_TOKEN=$(curl -s -X POST https://www.mock4mcp.dev/api/token \
  -H 'Content-Type: application/json' -d "{\"email\":\"$M4M_EMAIL\"}" | jq -r .access_token)

# m4m <server> <json-rpc-method> [params-json]   -> raw JSON-RPC response
m4m() {
  local params="${3:-}"; [ -z "$params" ] && params='{}'
  curl -s "https://$1.mock4mcp.dev/mcp" \
    -H "Authorization: Bearer $M4M_TOKEN" -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$2\",\"params\":$params}"
}
# m4m_call <server> <tool> [arguments-json]   -> the tool's result JSON
m4m_call() {
  local args="${3:-}"; [ -z "$args" ] && args='{}'
  m4m "$1" tools/call "{\"name\":\"$2\",\"arguments\":$args}" | jq -r '.result.content[0].text'
}

m4m hubspot tools/list | jq -r '.result.tools[].name'
m4m_call gmail search_emails '{"query":"is:unread"}' | jq '.messages | length'
```

## Connect an assistant instead

- Claude Code: `claude mcp add --transport http mock-hubspot https://hubspot.mock4mcp.dev/mcp`, then `/mcp` to sign in.
- Claude, ChatGPT, Cursor, VS Code: add the URL as a custom connector or MCP server. Sign in with any email.

## Good to know

- Tool errors come back as a normal result with `isError: true` and a JSON message; protocol errors (unknown tool) are JSON-RPC errors.
- `POST https://www.mock4mcp.dev/api/reset` with `{"email": "..."}` restores the seed data.
- Every request is visible at `https://www.mock4mcp.dev/inspector?email=<the same email>`.
- Related skills: `mock4mcp-smoke-test`, `mock4mcp-test-scenarios`, `mock4mcp-oauth-check`, `mock4mcp-add-service`.
