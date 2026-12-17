<p align="center"><img src="brand/logo.svg" width="120" alt="mock4mcp sock puppet logo"></p>

<h1 align="center">mock4mcp</h1>

<p align="center"><em>Mock it till you make it.</em></p>

Mock MCP servers for testing MCP client integrations: realistic tools, fictional data, and a real OAuth 2.1 flow where "sign-in" just means typing any test email address.

| Host | What |
|---|---|
| `www.mock4mcp.dev` | Website: server list, connect instructions, test tokens, sandbox reset |
| `oauth.mock4mcp.dev` | OAuth 2.1 authorization server (PKCE S256, CIMD, DCR, refresh tokens, resource indicators) |
| `hubspot.mock4mcp.dev/mcp` | Mock HubSpot CRM (12 tools) |
| `gmail.mock4mcp.dev/mcp` | Mock Gmail (12 tools) |
| `github.mock4mcp.dev/mcp` | Mock GitHub: repos, files, issues, PRs (15 tools, modeled on github/github-mcp-server) |
| `slack.mock4mcp.dev/mcp` | Mock Slack: channels, threads, reactions (9 tools, modeled on the reference Slack server) |
| `linear.mock4mcp.dev/mcp` | Mock Linear: issues, projects, teams (12 tools, modeled on Linear's MCP) |
| `notion.mock4mcp.dev/mcp` | Mock Notion: pages, a Tasks database, comments (9 tools, modeled on Notion's MCP) |
| `calendar.mock4mcp.dev/mcp` | Mock Google Calendar: events, invites, free/busy (10 tools, modeled on google-calendar-mcp) |

### "Add to…" links

Claude and ChatGPT have no documented deep link that pre-fills a custom connector. Each server row therefore offers:
- **Claude / ChatGPT:** copies the URL and opens a guided dialog with a button to the right settings page (`claude.ai/customize/connectors`). These dialogs are shareable links: `https://www.mock4mcp.dev/servers/<id>?add=claude` (or `?add=chatgpt`).
- **Cursor / VS Code:** real install links (`cursor://anysphere.cursor-deeplink/mcp/install?…`, `vscode:mcp/install?…`), marked beta because support varies by version, plus copyable `code --add-mcp` and `claude mcp add` commands.

A service's `"logo": "simple-icons:<slug>"` is resolved to an inline SVG at build time. If there's no logo, the site shows the `icon` letters on `color`.

Everything runs in a single Cloudflare Worker. The hostname picks the handler. Each `(service, email)` pair gets its own Durable Object sandbox. It is seeded from fixtures, keeps writes, and re-seeds after 72 hours idle, when the fixtures change, or when you click "Reset" on the website.

## Agent Skills (Claude Code plugin)

Five skills that teach coding agents to test against mock4mcp:

| Skill | Use it to |
|---|---|
| `mock4mcp` | connect to and call the mock servers (URLs, test tokens, shell helpers) |
| `mock4mcp-smoke-test` | check one or all servers end to end and report ✓/✗ |
| `mock4mcp-test-scenarios` | run ready-made scenarios with exact expected results on fresh seed data |
| `mock4mcp-oauth-check` | verify your MCP client's OAuth flow and diagnose failures with the inspector |
| `mock4mcp-add-service` | add a new mock service with JSON config |

Install in Claude Code:

```
/plugin install mock4mcp --marketplace mock4mcp/mock4mcp
```

On older Claude Code versions, run `/plugin marketplace add mock4mcp/mock4mcp` and then `/plugin install mock4mcp@mock4mcp`. Ask "smoke-test the Gmail mock", or run `/mock4mcp:mock4mcp-smoke-test`. The same skills are published for other agents at `https://www.mock4mcp.dev/.well-known/agent-skills/index.json`. Their source is `skills/<name>/SKILL.md`; check changes with `claude plugin validate .`.

## Request inspector

`www.mock4mcp.dev/inspector` shows every request to the OAuth and MCP hosts for a test email: method, URL, status, timing, request and response **headers** and **bodies**. JSON-RPC tool results are also decoded from `result.content[].text`. Each request has a "Copy as cURL" button and a deep link (`#e<id>`).

- **Connection** = (client, server, test email). OAuth steps before sign-in (DCR registration, the sign-in page) are linked to the connection once the user signs in. Discovery requests from clients that haven't signed in yet can't be tied to anyone, so they appear under **Unattributed**.
- Capture happens in `src/index.ts` (`waitUntil`, so responses aren't slowed). Handlers label requests via `annotate()` in `src/inspect/capture.ts`. Storage is a single SQLite Durable Object (`src/inspect/hub.ts`): 48h retention, 6h for unattributed traffic, bodies capped at 64 KB.
- Viewing works like the sandbox: anyone who types an email can see that email's logs. IP-address and cookie headers are therefore stripped before storage. Bearer tokens are kept; they only grant access to the same fictional sandbox.

## Usage stats and feedback

- **Feedback:** a 👍/👎 widget appears on the website and inspector. Each vote is checked by Cloudflare Turnstile on the server; the Turnstile script loads only when someone clicks. There's one vote per browser (it can be changed) and at most 3 new voters per network per day.
- **Stats:** `/admin/stats` shows active test users, connections, tool calls and errors by client and by server, a daily chart, and votes split into all humans versus people who actually connected a server. Usage counters are kept for about a year, separately from the 48-hour request log.
- **Privacy:** only keyed HMACs of emails and networks are stored, never the raw values.

Both are **off until configured** (in `wrangler.jsonc` vars, plus secrets):

| Setting | Where | Enables |
|---|---|---|
| `TURNSTILE_SITE_KEY` (public) + `TURNSTILE_SECRET` (`wrangler secret put`) | Cloudflare dashboard → Turnstile → Add widget | the 👍/👎 widget |
| `ACCESS_TEAM_DOMAIN` (e.g. `myteam.cloudflareaccess.com`) + `ACCESS_AUD` (the application's AUD tag) | Zero Trust → Access → Applications → self-hosted app for `www.<domain>/admin*` | `/admin/stats`. The Worker also verifies the Access JWT, so the page can't be reached if Access is misconfigured |
| `WEB_ANALYTICS_TOKEN` (optional) | Analytics & Logs → Web Analytics | cookie-free page-view analytics |

In local dev, `/admin/stats` is open and Turnstile uses its official always-pass test keys.

## Adding a mock server (config only)

```
services/<id>/            # <id> becomes the subdomain
  service.json            # name, description, mimics, scopes, instructions
  tools.json              # MCP tools: name, description, inputSchema, handler
  data/<collection>.json  # seed records; strings may use {{templates}}
```

Then add `{ "pattern": "<id>.mock4mcp.dev", "custom_domain": true }` to `routes` in `wrangler.jsonc`. `npm run registry` validates the configs and compiles them into `src/generated/registry.ts`.

### Handlers

| type | does | key options |
|---|---|---|
| `static` | returns a rendered template | `response` |
| `list` | filter/search/sort/paginate a collection | `where`, `search`, `query` (Gmail-style syntax), `filterGroups` (HubSpot-style), `sort`, `pagination`, `project`, `notFoundIfEmpty` |
| `get` | fetch by id, or batch with `each` | `id`, `each`, `project`, `notFound` |
| `create` | insert records, optionally batched | `record`, `idStrategy` (`numeric`/`hex`/`uuid`/`sequence` + `prefix`), `each`, `position` |
| `update` | deep-merge a patch and add/remove array items | `id`, `patch`, `arrayOps`, `each` |
| `delete` | remove a record | `id` |
| `switch` | dispatch on an argument (e.g. GitHub's `method: "get" \| "get_comments"`) | `on`, `cases`, `default` |

Each handler takes an optional `response` template. `collection` can be a template too, e.g. `"{{args.objectType}}"`.

### Templates

- `"{{expr}}"` as a whole string returns the raw value. `"Hi {{user.firstName}}"` interpolates.
- Expressions: paths (`args.x`, `item.id`, `user.email`), literals, `[a, b]` arrays, `a ?? b`, and functions: `now() nowSec() daysAgo hoursAgo daysFromNow dayAt(days,h,m) secAgo ms dateOnly uuid hex digits len join split trim replace truncate lower upper merge obj pick get find reject mapSet concat number string gt eq not first add`.
- `{"$map": "results", "as": "m", "to": {...}}` and `{"$if": "expr", "then": ..., "else": ...}`.
- Context: `args`, `user` (`email name firstName lastName domain accountId handle`), plus per handler `results total nextCursor` (list), `result`/`results`/`errors`, `item` (in `each`), `newId` (create), `record` (update).

Engine: `src/mcp/engine.ts`. Template language: `src/mcp/template.ts`.

## Run your own copy

```sh
git clone https://github.com/mock4mcp/mock4mcp.git
cd mock4mcp
npm install
npm run dev        # http://www.localhost:8787 and http://<service>.localhost:8787/mcp
```

To deploy on your own domain (the zone must be on your Cloudflare account):

1. In `wrangler.jsonc`, set `vars.BASE_DOMAIN` and change each `routes` pattern to your domain: apex, `www`, `oauth`, and one per service.
2. Point `REPO_URL` in `src/config.ts` at your fork.
3. Run `npx wrangler secret put JWT_SECRET --env=""` with a long random value.
4. Run `npm run deploy`, then `SMOKE_BASE=https://<your-domain> npm run smoke`.

## Contributing

New mock services are welcome. Add a folder under `services/` (see below) and a route in `wrangler.jsonc`. Make sure `npm test` passes: it renders every fixture and runs every tool that needs no arguments. Then open a pull request. Keep all data fictional: use `.example` domains and invented people and companies.

## Development

```sh
npm install
npm test          # engine unit tests against the real service configs
npm run dev       # http://www.localhost:8787, http://hubspot.localhost:8787/mcp, …
npm run smoke     # end-to-end OAuth + MCP client flow against the dev server
SMOKE_BASE=https://mock4mcp.dev npm run smoke
SMOKE_BASE=https://mock4mcp.dev SMOKE_CIMD=https://claude.ai/oauth/mcp-oauth-client-metadata \
  SMOKE_REDIRECT=https://claude.ai/api/mcp/auth_callback npm run smoke
npm run deploy
```

Secrets: `JWT_SECRET`. Set it with `wrangler secret put JWT_SECRET --env=""`. For local dev it lives in `.dev.vars`.

## Brand

The sock-puppet logo lives in `brand/logo.svg`. The build copies it to `public/logo.svg` and `public/favicon.svg` and inlines it in every page. After changing it, run `node scripts/render-brand.mjs` (needs Chrome) to regenerate `public/apple-touch-icon.png` and `public/og-image.png`.

## Design notes

- **Stateless auth.** Authorization codes, access and refresh tokens, and even DCR `client_id`s are HMAC-signed JWTs, so the OAuth server needs no storage. One consequence: codes are not strictly single-use within their 5-minute lifetime.
- **CIMD.** An `https://` `client_id` is fetched and validated: `client_id` must match the URL, no redirects, `redirect_uris` required, no shared-secret auth. Loopback redirect URIs may use any port (RFC 8252).
- **Audience binding.** Tokens carry the `resource` they were issued for, and a token for `gmail` is rejected by `hubspot`. Website test tokens use `aud: "*"`.
- **MCP transport.** Streamable HTTP with plain JSON responses, no SSE. Supports protocol versions 2024-11-05 through 2025-11-25 and JSON-RPC batches.

## License

[MIT](LICENSE). Service names and logos belong to their respective owners. mock4mcp is not affiliated with any vendor it imitates.
