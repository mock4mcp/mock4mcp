---
name: mock4mcp-test-scenarios
description: Ready-made test scenarios for each mock4mcp server (HubSpot, Gmail, GitHub, Slack, Linear, Notion, Google Calendar) with exact tool calls and expected results on fresh seed data, including create-then-read flows. Use when writing or running integration tests against mock MCP servers, or when you need known-good example calls and assertions.
---

# Test scenarios for mock4mcp

Expected values assume a **fresh sandbox**: use a new email per run (or reset it). Set up the helpers from the `mock4mcp` skill first:

```bash
export M4M_EMAIL="test+$(date +%s)@example.com"
export M4M_TOKEN=$(curl -s -X POST https://www.mock4mcp.dev/api/token -H 'Content-Type: application/json' \
  -d "{\"email\":\"$M4M_EMAIL\"}" | jq -r .access_token)
m4m_call() {
  local args="${3:-}"; [ -z "$args" ] && args='{}'
  curl -s "https://$1.mock4mcp.dev/mcp" -H "Authorization: Bearer $M4M_TOKEN" -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$2\",\"arguments\":$args}}" \
    | jq -r '.result.content[0].text'
}
```

## HubSpot (`hubspot`)

| Call | Expect |
|---|---|
| `m4m_call hubspot hubspot-search-objects '{"objectType":"contacts","query":"lumenharbor"}'` | `.total == 2` |
| `m4m_call hubspot hubspot-search-objects '{"objectType":"deals","filterGroups":[{"filters":[{"propertyName":"amount","operator":"GTE","value":"100000"}]}],"sorts":[{"propertyName":"amount","direction":"DESCENDING"}]}'` | amounts `320000, 185000, 142000` |
| `m4m_call hubspot hubspot-list-associations '{"objectType":"deals","objectId":"9300201","toObjectType":"contacts"}'` | `.results[0].toObjectId == 5100101` |
| `m4m_call hubspot hubspot-list-objects '{"objectType":"widgets"}'` | `isError` result: invalid argument |

Create then read:

```bash
m4m_call hubspot hubspot-batch-create-objects '{"objectType":"contacts","inputs":[{"properties":{"email":"ada@example.com","firstname":"Ada"}}]}'
m4m_call hubspot hubspot-search-objects '{"objectType":"contacts","query":"ada@example.com"}' | jq .total   # 1
```

## Gmail (`gmail`)

| Call | Expect |
|---|---|
| `m4m_call gmail search_emails '{"query":"is:unread"}'` | 3 messages |
| `m4m_call gmail search_emails '{"query":"from:priya has:attachment"}'` | 1 message |
| `m4m_call gmail search_emails '{}'` | `.resultSizeEstimate == 14` (Spam and Trash excluded) |
| `m4m_call gmail read_email '{"messageId":"nope"}'` | `isError` result: not found |

Send then find:

```bash
m4m_call gmail send_email '{"to":["someone@example.com"],"subject":"Scenario test","body":"hello"}'
m4m_call gmail search_emails '{"query":"in:sent subject:\"Scenario test\""}' | jq '.messages | length'   # 1
```

## GitHub (`github`)

| Call | Expect |
|---|---|
| `m4m_call github issue_read '{"method":"get","owner":"lumen-labs","repo":"atlas-api","issue_number":412}'` | title starts with `Rate limiter returns 500` |
| `m4m_call github issue_read '{"method":"get_comments","owner":"lumen-labs","repo":"atlas-api","issue_number":412}'` | 4 comments |
| `m4m_call github list_pull_requests '{"owner":"lumen-labs","repo":"atlas-api"}'` | 2 open PRs |
| `m4m_call github get_file_contents '{"owner":"lumen-labs","repo":"atlas-api","path":"README.md"}'` | `.content` contains `# atlas-api` |

Create then read: `issue_write` with `{"method":"create","owner":"lumen-labs","repo":"atlas-api","title":"New bug"}` returns `number: 413`; `issue_read` `get` 413 returns it.

## Slack (`slack`)

| Call | Expect |
|---|---|
| `m4m_call slack slack_get_channel_history '{"channel_id":"C03INCIDENT"}'` | 1 top-level message (replies excluded) |
| `m4m_call slack slack_get_thread_replies '{"channel_id":"C03INCIDENT","thread_ts":"<ts from above>"}'` | 4 messages (parent + 3 replies) |
| `m4m_call slack slack_search_messages '{"query":"rate limiter in:#incidents"}'` | `.messages.total == 1` |

Post then read: `slack_post_message` to `C04RANDOM00` returns a `ts` like `1734567890.123456`; history of `C04RANDOM00` now includes it.

## Linear (`linear`)

| Call | Expect |
|---|---|
| `m4m_call linear list_issues '{"assignee":"me"}'` | 4 issues |
| `m4m_call linear get_issue '{"id":"ENG-318"}'` | `priorityLabel == "Urgent"` |
| `m4m_call linear create_issue '{"title":"Flaky test","team":"ENG","priority":2}'` | `identifier == "ENG-319"` |

## Notion (`notion`)

| Call | Expect |
|---|---|
| `m4m_call notion notion-search '{"query":"runbook"}'` | first result title `On-call runbook` |
| `m4m_call notion notion-fetch '{"id":"<url from search>"}'` | `.content` contains `SEV2` |

## Google Calendar (`calendar`)

| Call | Expect |
|---|---|
| `m4m_call calendar get-current-time` | current ISO time |
| `m4m_call calendar list-events "{\"calendarId\":\"primary\",\"timeMin\":\"$(date -u +%FT%TZ)\",\"timeMax\":\"$(date -u -v+7d +%FT%TZ 2>/dev/null \|\| date -u -d '+7 days' +%FT%TZ)\"}"` | at least 5 upcoming events |
| `m4m_call calendar search-events '{"query":"design review"}'` | 1 event; `respond-to-event` with `"response":"accepted"` updates your attendee status |

## Tips

- Dates in Gmail, Calendar and Slack data are relative to when the sandbox was seeded, so assert on counts and ids, not absolute timestamps.
- Watch any scenario live at `https://www.mock4mcp.dev/inspector?email=$M4M_EMAIL`.
