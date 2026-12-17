---
name: mock4mcp-add-service
description: Add a new mock MCP server (e.g. Stripe, Jira, Salesforce) to a mock4mcp checkout using only JSON config (service.json, tools.json, data/*.json), then validate and run it locally. Use when asked to mock another service or extend mock4mcp.
---

# Add a mock service to mock4mcp

Work in a clone of `https://github.com/mock4mcp/mock4mcp`. A service is a folder; the folder name becomes the subdomain.

## 1. Create the folder

```
services/<id>/
  service.json      # metadata
  tools.json        # MCP tools: name, description, inputSchema, handler
  data/<collection>.json   # seed records (arrays); strings may use {{templates}}
```

`service.json`:

```json
{
  "id": "jira",
  "name": "Mock Jira",
  "mimics": "Jira",
  "description": "A sandboxed Jira site with sample projects and issues…",
  "logo": "simple-icons:jira",
  "icon": "JR",
  "color": "#0052cc",
  "version": "1.0.0",
  "scopes": ["read:jira-work", "write:jira-work"],
  "instructions": "This is a MOCK Jira provided by mock4mcp.dev for testing…"
}
```

## 2. Write tools

Mirror the real MCP server's tool names and arguments where documented. Each tool has a `handler`:

| `type` | Does | Key options |
|---|---|---|
| `list` | filter, search, sort, paginate a collection | `where`, `search`, `query` (Gmail-style), `filterGroups` (HubSpot-style), `sort`, `pagination` (`cursor` or `page`), `project`, `notFoundIfEmpty` |
| `get` | fetch by id, or batch with `each` | `id`, `each`, `notFound` |
| `create` | insert records | `record`, `idStrategy` (`numeric`, `hex`, `uuid`, `sequence` + `prefix`), `each`, `position` |
| `update` | merge a patch, add/remove array items | `id`, `patch`, `arrayOps`, `each` |
| `delete` | remove a record | `id` |
| `switch` | dispatch on an argument | `on`, `cases`, `default` |
| `static` | return a template | `response` |

Templates: `"{{args.x}}"` returns the raw value; `"Hi {{user.firstName}}"` interpolates. Use `a ?? b`, `{"$map": "results", "as": "r", "to": {…}}`, `{"$if": "expr", "then": …}`, and functions like `now() daysAgo(n) dayAt(d,h,m) uuid() hex(n) merge obj pick get find reject join replace trim`. The full list is in the README.

Seed data: fictional people and companies only, `.example` domains. Use `{{user.email}}`, `{{user.name}}` and relative dates (`{{daysAgo(3)}}`) so each sandbox feels personal and current.

## 3. Register the route

Add `{ "pattern": "<id>.mock4mcp.dev", "custom_domain": true }` to `routes` in `wrangler.jsonc`.

## 4. Validate and run

```bash
npm run registry   # validates every config; fails with file/tool-specific errors
npm test           # renders every fixture and runs every tool that needs no arguments
npm run dev        # http://<id>.localhost:8787/mcp and http://www.localhost:8787/servers/<id>
npm run smoke      # full OAuth + MCP flow against the dev server
```

Then use the `mock4mcp-smoke-test` skill against `<id>` locally, and open a pull request.
