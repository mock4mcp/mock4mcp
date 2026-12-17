---
name: mock4mcp-oauth-check
description: Verify an MCP client's OAuth 2.1 implementation (discovery, client registration via CIMD or DCR, PKCE, resource indicators, token refresh) against mock4mcp and diagnose failures with the request inspector. Use when an MCP client can't connect, sign in or stay signed in, or when testing a new client's auth support.
---

# Check an MCP client's OAuth against mock4mcp

mock4mcp's OAuth server (`https://oauth.mock4mcp.dev`) is spec-compliant but accepts any email, so you can test the client's auth code without real accounts.

## 1. Connect and sign in

Point the client at a mock server, e.g. `https://hubspot.mock4mcp.dev/mcp`. When the sign-in page opens, enter a test email you will remember, e.g. `oauth-check@example.com`.

## 2. Read the exchange in the inspector

Open `https://www.mock4mcp.dev/inspector?email=oauth-check@example.com`, pick the connection, and check the requests in order:

| Step | Expected request | What to verify |
|---|---|---|
| 1 | `POST /mcp` → `401` | Client reads `WWW-Authenticate: Bearer resource_metadata="…"`. Requests before sign-in appear under **Unattributed**. |
| 2 | `GET /.well-known/oauth-protected-resource/mcp` | `authorization_servers` is `https://oauth.mock4mcp.dev` |
| 3 | `GET oauth…/.well-known/oauth-authorization-server` | Client discovers endpoints instead of guessing them |
| 4 | `POST /register` **or** an https `client_id` | DCR body has `redirect_uris`; or the CIMD document's `client_id` equals its URL |
| 5 | `GET /authorize` | Has `code_challenge`, `code_challenge_method=S256`, `state`, and `resource=https://hubspot.mock4mcp.dev/mcp` |
| 6 | `POST /token` (`authorization_code`) | Has `code_verifier`, the same `redirect_uri`, and `resource` |
| 7 | `POST /mcp` with `Authorization: Bearer …` | `initialize`, then `tools/list` succeed |
| 8 | Later: `POST /token` (`refresh_token`) | Client refreshes before or after the 1-hour access token expires |

## 3. Common failures

| Symptom in the inspector | Cause |
|---|---|
| `authorize: client rejected (…)` | CIMD document unreachable, its `client_id` doesn't match its URL, or it redirects |
| `authorize: redirect_uri not registered` | The redirect URI isn't in the client's registered `redirect_uris` (loopback ports may vary) |
| `/authorize` redirects back with `error=invalid_request` | Missing PKCE `code_challenge` or a method other than `S256` |
| `token: authorization_code` → `400 invalid_grant` | Wrong `code_verifier`, reused or expired code (5 minutes), or a different `redirect_uri` |
| `401: token issued for a different server` | Token minted for one server (`resource`) sent to another; request a token per server |
| `401: access token expired` | Client didn't refresh; access tokens last 1 hour |

## 4. Report

List each step as ✓/✗ with the inspector's summary line, and for failures quote the relevant request or response body.
