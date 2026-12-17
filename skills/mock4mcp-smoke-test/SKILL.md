---
name: mock4mcp-smoke-test
description: Smoke-test one or all mock4mcp MCP servers end to end (auth challenge, token, initialize, tools/list, every read-only tool) and report what passed or failed. Use when asked to check that a mock MCP server works, or to verify mock4mcp before running integration tests.
---

# Smoke-test mock4mcp servers

Checks, for each server:

1. An unauthenticated request gets `401` with a `WWW-Authenticate` header pointing at protected resource metadata.
2. `initialize` succeeds with a test token.
3. `tools/list` returns tools.
4. Every tool with no required arguments runs without `isError`.

Servers: `github gmail calendar hubspot linear notion slack` (or the ids in `https://www.mock4mcp.dev/api/services`).

## Run it

Requires `curl` and `jq`. Pass server ids as arguments, or none for all.

```bash
m4m_smoke() {
  local servers="${*:-github gmail calendar hubspot linear notion slack}" fails=0
  local email="smoke+$(date +%s)@example.com"
  local token; token=$(curl -s -X POST https://www.mock4mcp.dev/api/token -H 'Content-Type: application/json' \
    -d "{\"email\":\"$email\"}" | jq -r .access_token)
  rpc() { curl -s "https://$1.mock4mcp.dev/mcp" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' -d "$2"; }
  for s in $servers; do
    local base="https://$s.mock4mcp.dev/mcp"
    local auth; auth=$(curl -s -o /dev/null -D - -X POST "$base" -H 'Content-Type: application/json' -d '{}' | tr -d '\r' | grep -i '^www-authenticate:')
    [[ "$auth" == *resource_metadata=* ]] && echo "✓ $s: 401 challenge" || { echo "✗ $s: missing WWW-Authenticate"; fails=$((fails+1)); }
    local init; init=$(rpc "$s" '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' | jq -r '.result.serverInfo.name // "ERROR"')
    [ "$init" != "ERROR" ] && echo "✓ $s: initialize ($init)" || { echo "✗ $s: initialize failed"; fails=$((fails+1)); }
    local tools; tools=$(rpc "$s" '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
    echo "✓ $s: $(echo "$tools" | jq '.result.tools | length') tools"
    for t in $(echo "$tools" | jq -r '.result.tools[] | select((.inputSchema.required // []) | length == 0) | .name'); do
      local err; err=$(rpc "$s" "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"$t\",\"arguments\":{}}}" | jq -r 'if .result then (.result.isError | tostring) else "protocol-error" end')
      [ "$err" = "false" ] && echo "  ✓ $t" || { echo "  ✗ $t ($err)"; fails=$((fails+1)); }
    done
  done
  echo; [ "$fails" = 0 ] && echo "All checks passed ($email)" || echo "$fails check(s) failed ($email)"
  echo "Requests: https://www.mock4mcp.dev/inspector?email=$email"
}
m4m_smoke            # all servers
m4m_smoke gmail      # one server
```

## Report

Summarise the ✓/✗ lines per server. For any failure, open the inspector link printed at the end: it shows the exact request and response for every call.
