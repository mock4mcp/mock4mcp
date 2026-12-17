#!/usr/bin/env node
/**
 * End-to-end check that behaves like a real MCP client.
 *   npm run smoke                       # against `npm run dev` (http://*.localhost:8787)
 *   SMOKE_BASE=https://mock4mcp.dev npm run smoke
 *   SMOKE_CIMD=https://…/client.json    # also exercise a Client ID Metadata Document
 */
import { createHash, randomBytes } from "node:crypto";

const base = new URL(process.env.SMOKE_BASE ?? "http://localhost:8787");
const origin = (sub) => `${base.protocol}//${sub ? sub + "." : ""}${base.host}`;
const REDIRECT = process.env.SMOKE_REDIRECT ?? "http://127.0.0.1:53682/callback";
const EMAIL = process.env.SMOKE_EMAIL ?? `smoke+${Date.now()}@example.com`;
let failures = 0;

function check(cond, label, extra) {
  console.log(`${cond ? "✓" : "✗"} ${label}`);
  if (!cond) {
    failures++;
    if (extra !== undefined) console.log("   ", typeof extra === "string" ? extra.slice(0, 400) : JSON.stringify(extra).slice(0, 400));
  }
  return cond;
}

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function oauthFlow(service, clientId) {
  const mcp = `${origin(service)}/mcp`;
  const r401 = await fetch(mcp, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const wa = r401.headers.get("www-authenticate") ?? "";
  check(r401.status === 401 && wa.includes("resource_metadata="), `${service}: unauthenticated POST → 401 + WWW-Authenticate`, wa);
  const prmUrl = /resource_metadata="([^"]+)"/.exec(wa)?.[1];
  const prm = await (await fetch(prmUrl)).json();
  check(prm.resource === mcp && prm.authorization_servers?.length === 1, `${service}: protected resource metadata`, prm);
  const as = await (await fetch(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
  check(as.client_id_metadata_document_supported === true && as.code_challenge_methods_supported.includes("S256"), `${service}: AS metadata advertises CIMD + S256`, as);

  if (!clientId) {
    const reg = await fetch(as.registration_endpoint, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Smoke Test Client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
    });
    const regJson = await reg.json();
    check(reg.status === 201 && regJson.client_id, `${service}: dynamic client registration`, regJson);
    clientId = regJson.client_id;
  }

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(8));
  const authUrl = new URL(as.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, state, code_challenge: challenge, code_challenge_method: "S256", resource: mcp, scope: (prm.scopes_supported ?? []).join(" ") })) authUrl.searchParams.set(k, v);
  const page = await fetch(authUrl);
  const html = await page.text();
  const req = /name="req" value="([^"]+)"/.exec(html)?.[1];
  check(page.status === 200 && req, `${service}: sign-in page renders`, html);

  const post = await fetch(`${new URL(as.authorization_endpoint).origin}/authorize`, {
    method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ req, email: EMAIL, action: "approve" }),
  });
  const loc = new URL(post.headers.get("location") ?? "http://x/");
  check(post.status === 302 && loc.searchParams.get("state") === state && loc.searchParams.get("iss") === as.issuer, `${service}: approve → redirect with code, state, iss`, loc.toString());
  const code = loc.searchParams.get("code");

  const bad = await fetch(as.token_endpoint, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: "wrong" }) });
  check(bad.status === 400 && (await bad.json()).error === "invalid_grant", `${service}: wrong PKCE verifier rejected`);

  const tok = await fetch(as.token_endpoint, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: mcp }) });
  const tj = await tok.json();
  check(tok.ok && tj.access_token && tj.refresh_token, `${service}: code exchanged for tokens`, tj);

  const ref = await fetch(as.token_endpoint, { method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tj.refresh_token, client_id: clientId }) });
  check(ref.ok && (await ref.json()).access_token, `${service}: refresh_token grant`);
  return tj.access_token;
}

async function rpc(service, token, method, params, id = 1) {
  const r = await fetch(`${origin(service)}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify(id === null ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params }),
  });
  if (r.status === 202) return { status: 202 };
  return { status: r.status, headers: r.headers, body: await r.json() };
}

const tool = async (service, token, name, args) => {
  const r = await rpc(service, token, "tools/call", { name, arguments: args });
  const res = r.body.result;
  return { isError: res?.isError, data: res ? JSON.parse(res.content[0].text) : r.body };
};

console.log(`Smoke testing ${base.origin} as ${EMAIL}\n`);

const home = await fetch(`${origin("www")}/`);
check(home.ok && (await home.text()).includes("Pick a server and add it to your assistant"), "website renders");

const hs = await oauthFlow("hubspot", process.env.SMOKE_CIMD);
const init = await rpc("hubspot", hs, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } });
check(init.body.result?.protocolVersion === "2025-06-18" && init.headers.get("mcp-session-id"), "hubspot: initialize", init.body);
check((await rpc("hubspot", hs, "notifications/initialized", {}, null)).status === 202, "hubspot: notification → 202");
const list = await rpc("hubspot", hs, "tools/list", {});
check(list.body.result?.tools?.length >= 10, `hubspot: tools/list (${list.body.result?.tools?.length} tools)`);
const me = await tool("hubspot", hs, "hubspot-get-user-details", {});
check(me.data.user === EMAIL, "hubspot: user details reflect test email", me.data);
const created = await tool("hubspot", hs, "hubspot-batch-create-objects", { objectType: "contacts", inputs: [{ properties: { email: "smoke@example.com", firstname: "Smokey" } }] });
check(!created.isError && created.data.results?.[0]?.id, "hubspot: create contact", created.data);
const found = await tool("hubspot", hs, "hubspot-search-objects", { objectType: "contacts", query: "smokey" });
check(found.data.total === 1, "hubspot: created contact is searchable (sandbox persists)", found.data);
const invalid = await tool("hubspot", hs, "hubspot-list-objects", { objectType: "nope" });
check(invalid.isError === true, "hubspot: invalid args → isError result");

const gm = await oauthFlow("gmail");
const wrongAud = await rpc("hubspot", gm, "tools/list", {});
check(wrongAud.status === 401, "gmail-scoped token rejected by hubspot (audience check)");
const inbox = await tool("gmail", gm, "search_emails", { query: "is:unread" });
check(inbox.data.messages?.length === 3, "gmail: search is:unread", inbox.data);
const thread = await tool("gmail", gm, "get_thread", { threadId: inbox.data.messages[0].threadId });
check(thread.data.messages?.length >= 1, "gmail: get_thread");
const sent = await tool("gmail", gm, "send_email", { to: ["someone@example.com"], subject: "Smoke", body: "hello" });
check(sent.data.labelIds?.[0] === "SENT", "gmail: send_email", sent.data);

const tt = await (await fetch(`${origin("www")}/api/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL }) })).json();
const viaTest = await tool("gmail", tt.access_token, "search_emails", { query: "subject:smoke in:sent" });
check(viaTest.data.messages?.length === 1, "website test token works and shares the OAuth sandbox", viaTest.data);
const reset = await fetch(`${origin("www")}/api/reset`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL }) });
check(reset.ok, "sandbox reset");
const afterReset = await tool("gmail", tt.access_token, "search_emails", { query: "subject:smoke in:sent" });
check(afterReset.data.messages?.length === 0, "reset restores fixtures", afterReset.data);

// Every registered server: discovery + tools/list + one read-only tool with no required args.
const all = await (await fetch(`${origin("www")}/api/services`)).json();
for (const svc of all) {
  const host = svc.id;
  const unauth = await fetch(`${origin(host)}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const tl = await rpc(host, tt.access_token, "tools/list", {});
  check(unauth.status === 401 && tl.body.result?.tools?.length === svc.tools.length, `${host}: 401 without token, ${svc.tools.length} tools with test token`, tl.body);
}

// Inspector: logs are written in waitUntil, so give them a moment.
await new Promise((r) => setTimeout(r, 1500));
const ins = await (await fetch(`${origin("www")}/api/inspector/connections?email=${encodeURIComponent(EMAIL)}`)).json();
const hsConn = ins.connections?.filter((c) => c.service === "hubspot").sort((a, b) => b.requests - a.requests)[0];
check(ins.connections?.length >= 3 && hsConn, `inspector: connections listed (${ins.connections?.length})`, ins);
const evs = (await (await fetch(`${origin("www")}/api/inspector/events?email=${encodeURIComponent(EMAIL)}&conn=${encodeURIComponent(hsConn?.conn ?? "")}`)).json()).events ?? [];
const sums = evs.map((e) => e.summary);
check([...(process.env.SMOKE_CIMD ? [] : ["register client"]), "authorize: sign-in page", "authorize: signed in", "token: authorization_code", "token: refresh_token", "initialize", "tools/call hubspot-search-objects"].every((x) => sums.some((s) => s.startsWith(x))),
  "inspector: OAuth flow steps + MCP calls grouped under the hubspot connection", sums);
const toolEv = evs.find((e) => e.summary.startsWith("tools/call hubspot-search-objects"));
const detail = await (await fetch(`${origin("www")}/api/inspector/events/${toolEv?.id}?email=${encodeURIComponent(EMAIL)}`)).json();
const reqH = Object.fromEntries(detail.detail?.reqHeaders ?? []);
check(reqH.authorization?.startsWith("Bearer ") && detail.detail.reqBody.includes("smokey") && detail.detail.resBody.includes("smoke@example.com") && !("cf-connecting-ip" in reqH),
  "inspector: event detail has headers + request/response bodies, IP headers stripped", detail);
const other = await fetch(`${origin("www")}/api/inspector/events/${toolEv?.id}?email=someone-else@example.com`);
check(other.status === 404, "inspector: another email cannot read this event");

// Public like count.
{
  const c = await fetch(`${origin("www")}/api/feedback/count`);
  const j = await c.json().catch(() => ({}));
  check(c.status === 503 || typeof j.likes === "number", `like count endpoint (${c.status}, likes=${j.likes})`);
}

// Unique visitor count (read-only in production so tests never inflate it).
{
  const c = await (await fetch(`${origin("www")}/api/visitors/count`)).json();
  const bot = await (await fetch(`${origin("www")}/api/visit`, { method: "POST", headers: { "content-type": "application/json", "user-agent": "smoke-test-bot" }, body: JSON.stringify({ visitor: "smoke-visitor-0001" }) })).json();
  check(typeof c.visitors === "number" && bot.counted === false, `visitor count readable (${c.visitors}) and automated clients not counted`);
}

// Agent-facing discovery files.
{
  const robots = await (await fetch(`${origin("www")}/robots.txt`)).text();
  const llms = await fetch(`${origin("www")}/llms.txt`);
  const llmsBody = await llms.text();
  const dir = await (await fetch(`${origin("www")}/.well-known/mcp.json`)).json();
  const card = await (await fetch(`${origin("gmail")}/.well-known/mcp.json`)).json();
  const sitemap = await (await fetch(`${origin("www")}/sitemap.xml`)).text();
  check(robots.includes("Sitemap:") && llms.ok && llmsBody.startsWith("# mock4mcp") && sitemap.includes("<urlset")
    && dir.serverCards?.length === all.length + 1 && card.transport?.endpoint === `${origin("gmail")}/mcp` && card.serverInfo?.name === "mock4mcp-gmail",
    "agent discovery: robots, sitemap, llms.txt, MCP directory and server card");
}

// mock4mcp Console: full OAuth flow on www, then its tools.
{
  const ct = await oauthFlow("www");
  const list = await tool("www", ct, "list_mock_servers", {});
  check(list.data.servers?.length === all.length, `console: list_mock_servers (${list.data.servers?.length})`, list.data);
  const mine = await tool("www", ct, "list_my_requests", { limit: 5 });
  check(Array.isArray(mine.data.requests) && mine.data.requests.length > 0, "console: list_my_requests returns this user's requests", mine.data);
  const tok = await tool("www", ct, "get_test_token", {});
  check(typeof tok.data.access_token === "string" && tok.data.email === EMAIL, "console: get_test_token for the signed-in email");
  const reset = await tool("www", ct, "reset_sandbox", { server: "gmail" });
  check(reset.data.reset?.[0] === "gmail", "console: reset_sandbox");
  const wrongAud = await rpc("hubspot", ct, "tools/list", {});
  check(wrongAud.status === 401, "console token rejected by hubspot (audience check)");
  const card = await (await fetch(`${origin("www")}/.well-known/mcp/server-card.json`)).json();
  const prm = await (await fetch(`${origin("www")}/.well-known/oauth-protected-resource`)).json();
  check(card.serverInfo?.name === "mock4mcp-console" && prm.authorization_servers?.[0] === origin("oauth"), "console: server card + protected resource metadata on www");
}

// Auth.md anonymous agent registration: assertion -> jwt-bearer -> MCP call.
{
  const asMeta = await (await fetch(`${origin("oauth")}/.well-known/oauth-authorization-server`)).json();
  const reg = await (await fetch(asMeta.agent_auth.identity_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "anonymous" }) })).json();
  const tok = await (await fetch(asMeta.token_endpoint, { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: reg.identity_assertion, resource: `${origin("slack")}/mcp` }) })).json();
  const ch = await tool("slack", tok.access_token, "slack_list_channels", {});
  check(reg.registration_type === "anonymous" && tok.access_token && ch.data.channels?.length === 5, "auth.md: anonymous agent registration -> jwt-bearer token -> tool call", { reg, tok });
}

// A2A directory agent + ARD catalog + Poppy manifest.
{
  const agent = await (await fetch(`${origin("www")}/.well-known/agent-card.json`)).json();
  const r = await (await fetch(`${origin("www")}/a2a`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { role: "user", messageId: "m1", parts: [{ kind: "text", text: "Which mock servers are available?" }] } } }) })).json();
  check(agent.skills?.length === 3 && r.result?.parts?.[0]?.text?.includes("Mock Gmail"), "a2a: agent card + message/send answers", r);
  const cat = await (await fetch(`${origin("www")}/.well-known/ai-catalog.json`)).json();
  const poppy = await (await fetch(`${origin("www")}/.well-known/poppy.json`)).json();
  check(cat.entries?.length === all.length + 4 && poppy.protocol_version === "1.0", `ai-catalog (${cat.entries?.length} entries) + poppy.json`);
}

// Feedback + stats (local dev only: production keeps them off until Turnstile/Access are configured).
if (base.hostname === "localhost") {
  const vote = (voter) => fetch(`${origin("www")}/api/feedback`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ vote: 1, voter, token: "XXXX.DUMMY.TOKEN.XXXX", page: "/", email: EMAIL }) });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await vote(`smoke-voter-${Date.now()}-${i}`)).status);
  check(codes.includes(429) && codes.every((c) => c === 200 || c === 429), `feedback: votes accepted, then capped per network (${codes.join(",")})`);
  const bad = await fetch(`${origin("www")}/api/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ vote: 7, voter: "x", token: "t" }) });
  check(bad.status === 400, "feedback: invalid vote rejected");
  const thumbsDown = await fetch(`${origin("www")}/api/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ vote: -1, voter: "smoke-voter-down", token: "XXXX.DUMMY.TOKEN.XXXX" }) });
  check(thumbsDown.status === 400, "feedback: thumbs-down no longer accepted");
  const st = await (await fetch(`${origin("www")}/admin/stats?format=json&days=7`)).json();
  check(st.totals?.calls > 0 && st.byService?.some((x) => x.service === "hubspot") && st.byClient?.length > 0, "stats: usage counters populated", st.totals);
  const page = await fetch(`${origin("www")}/admin/stats`);
  check(page.ok && (await page.text()).includes("Daily active users"), "stats: admin page renders locally");
} else {
  // Unauthenticated visitors must never see stats: either the page is disabled (404/403) or they end
  // up on the Cloudflare Access login.
  const adm = await fetch(`${origin("www")}/admin/stats`);
  const body = await adm.text();
  const onAccessLogin = new URL(adm.url).hostname.endsWith(".cloudflareaccess.com");
  check(!body.includes("Daily active users") && (adm.status === 404 || adm.status === 403 || onAccessLogin),
    `admin stats not publicly reachable (${adm.status} at ${new URL(adm.url).hostname})`);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
